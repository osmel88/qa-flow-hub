import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { Logger, VersioningType } from '@nestjs/common';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import { AppConfigService } from '../config/app-config.service';
import { AllExceptionsFilter } from '../errors/all-exceptions.filter';
import { RateLimitedError } from '../errors';
import { BacklogProbe } from '../observability/backlog.probe';
import { HttpMetrics, UNMATCHED_ROUTE } from '../observability/http-metrics';
import { OperationalMetrics } from '../observability/operational-metrics';
import { BILLING_WEBHOOK_ROUTE } from '../modules/billing/billing-webhooks.controller';
import { prefixOf, tokenFromHeaders } from '../modules/automation/api-key-token';
import { INGEST_ROUTE } from '../modules/automation/ingestion.controller';
import { SnapshotRateLimitStore } from './rate-limit-store';
import { REQUEST_ID_HEADER, resolveRequestId } from './request-id';

/**
 * The number of trusted proxy hops, readable by Fastify before configuration
 * is. The adapter has to exist before Nest builds the module graph, and the
 * validated configuration only exists after; this holder is the bridge, filled
 * in by `configureApp` before the first request is accepted.
 */
export class ProxyTrust {
  hops = 0;
  readonly trusts = (_address: string, hop: number): boolean => hop < this.hops;
}

/** Credential endpoints that get their own, stricter rate-limit budget. */
const AUTH_LIMITED_ROUTES = [
  'auth/login',
  'auth/register',
  'auth/refresh',
  'auth/mfa/verify',
  'auth/password/forgot',
  'auth/password/reset',
] as const;
const AUTH_BUCKET = 'auth:';
const WEBHOOK_BUCKET = 'billing-webhook:';
const IMPORT_BUCKET = 'import:';
const INGEST_BUCKET = 'ingest:';
/** Provider callbacks are small; anything bigger is not one. */
const WEBHOOK_MAX_BYTES = 64 * 1024;

/**
 * The Fastify adapter both `main.ts` and the integration harness boot.
 *
 * `genReqId` writes the resolved id back onto the raw request: the
 * request-context middleware sees a raw Node request, not Fastify's, and has to
 * arrive at the same id the error filter and the response header use.
 */
export function createFastifyAdapter(proxyTrust: ProxyTrust): FastifyAdapter {
  return new FastifyAdapter({
    trustProxy: proxyTrust.trusts,
    genReqId: (request: IncomingMessage) => {
      const id = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
      request.headers[REQUEST_ID_HEADER] = id;
      return id;
    },
  });
}

/**
 * Everything between "the module graph exists" and "listen": plugins, hooks,
 * routing conventions and the error filter.
 *
 * It is one function shared by `main.ts` and the integration harness on
 * purpose. A test application assembled by hand drifts from production one
 * forgotten plugin at a time, and then the tests prove a configuration that
 * nobody runs.
 */
export async function configureApp(
  app: NestFastifyApplication,
  proxyTrust: ProxyTrust,
): Promise<void> {
  const config = app.get(AppConfigService);
  proxyTrust.hops = config.trustProxyHops;

  const fastify = app.getHttpAdapter().getInstance();
  const metrics = new HttpMetrics();
  const requestLog = new Logger('HTTP');

  // First hook, so that every response carries the id — including the ones
  // produced before Nest runs: rate-limited, unmatched, rejected by a parser.
  fastify.addHook('onRequest', (request, reply, done) => {
    void reply.header('X-Request-Id', request.id);
    done();
  });

  // One line per request, after the response is sent. Method, route template,
  // status and duration only: never headers, never bodies, never the query
  // string, so a token in a URL or a password in a payload cannot reach a log.
  fastify.addHook('onResponse', (request, reply, done) => {
    const route = routeOf(request);
    metrics.observe({
      method: request.method,
      route,
      statusCode: reply.statusCode,
      seconds: reply.elapsedTime / 1000,
    });

    const line = {
      msg: 'request completed',
      requestId: String(request.id),
      method: request.method,
      route: route ?? UNMATCHED_ROUTE,
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime * 100) / 100,
    };
    // Probes arrive every few seconds from the orchestrator; at info level
    // they would drown the requests somebody actually made.
    if (route?.startsWith('/health') === true) {
      requestLog.debug(line);
    } else {
      requestLog.log(line);
    }
    done();
  });

  // Billing webhooks are authenticated by an HMAC over the exact bytes sent.
  // Keep those bytes before the JSON parser turns them into an object whose
  // re-serialisation would not match the signature.
  const webhookPrefix = `/${config.apiPrefix}/v1/${BILLING_WEBHOOK_ROUTE}/`;
  fastify.addHook('preParsing', async (request, _reply, payload) => {
    if (request.routeOptions.url?.startsWith(webhookPrefix) !== true) {
      return payload;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of payload) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > WEBHOOK_MAX_BYTES) {
        throw Object.assign(new Error('Request body is too large'), {
          statusCode: 413,
          code: 'FST_ERR_CTP_BODY_TOO_LARGE',
        });
      }
      chunks.push(buffer);
    }
    const rawBody = Buffer.concat(chunks);
    (request as FastifyRequest & { rawBody?: Buffer }).rawBody = rawBody;
    return Readable.from([rawBody]);
  });

  await app.register(import('@fastify/helmet'), contentSecurityPolicy(config));

  // Refresh tokens travel as an HttpOnly cookie; see RefreshCookieService.
  await app.register(import('@fastify/cookie'));

  // Evidence uploads. The parser truncates at the size limit instead of
  // throwing, so the attachments service sees the whole request, removes the
  // partial object and answers 413 itself. One file per request, on purpose.
  await app.register(import('@fastify/multipart'), {
    throwFileSizeLimit: false,
    limits: { files: 1, fields: 4, fileSize: config.storage.maxSizeBytes },
  });

  await app.register(import('@fastify/cors'), {
    origin: config.corsOrigins,
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'Content-Disposition', 'X-Export-Rows'],
  });

  // In-process store, per instance: with N replicas the effective limit is N
  // times the configured one. The edge in front of the API (proxy, CDN or load
  // balancer) is where the cluster-wide limit lives; see docs/deployment.md.
  const authRoutes = new Set(AUTH_LIMITED_ROUTES.map((path) => `/${config.apiPrefix}/v1/${path}`));
  const isAuthBucket = (key: string): boolean => key.startsWith(AUTH_BUCKET);
  const importRoutes = new RegExp(
    `^/${config.apiPrefix}/v1/projects/:projectId/imports(/:id/commit)?$`,
  );
  const ingestPrefix = `/${config.apiPrefix}/v1/${INGEST_ROUTE}/`;
  await app.register(import('@fastify/rate-limit'), {
    store: SnapshotRateLimitStore,
    keyGenerator: (request) => {
      const route = request.routeOptions.url ?? '';
      if (authRoutes.has(route)) {
        return `${AUTH_BUCKET}${request.ip}`;
      }
      if (route.startsWith(webhookPrefix)) {
        return `${WEBHOOK_BUCKET}${request.ip}`;
      }
      // CI pipelines often share egress IPs, so ingestion is limited per API
      // key prefix; a header that is not a well-formed key falls back to the IP.
      if (route.startsWith(ingestPrefix)) {
        const prefix = prefixOf(tokenFromHeaders(request.headers) ?? '');
        return `${INGEST_BUCKET}${prefix ?? `ip:${request.ip}`}`;
      }
      // Parsing and planning an import is the most expensive request the API
      // serves, so dry runs and commits share a much smaller bucket per client.
      return request.method === 'POST' && importRoutes.test(route)
        ? `${IMPORT_BUCKET}${request.ip}`
        : request.ip;
    },
    max: (_request, key) =>
      isAuthBucket(key)
        ? config.authRateLimit.max
        : key.startsWith(WEBHOOK_BUCKET)
          ? config.billing.webhookRateLimitMax
          : key.startsWith(IMPORT_BUCKET)
            ? config.imports.rateLimitMax
            : key.startsWith(INGEST_BUCKET)
              ? config.ingestion.rateLimitMax
              : config.rateLimit.max,
    timeWindow: (_request, key) =>
      isAuthBucket(key) ? config.authRateLimit.windowMs : config.rateLimit.windowMs,
    // An orchestrator probing every few seconds must never be told to back off.
    allowList: (request) => request.routeOptions.url?.startsWith('/health') === true,
    // A domain error and not a plain object, so the exception filter writes the
    // standard envelope. `Retry-After` is already on the reply by now.
    errorResponseBuilder: (_request, context) =>
      new RateLimitedError(
        `Too many requests, retry in ${context.after}`,
        Math.ceil(context.ttl / 1000),
      ),
  });

  if (config.metrics.enabled) {
    const expected = config.metrics.token;
    const operational = app.get(OperationalMetrics);
    const backlog = app.get(BacklogProbe);
    fastify.get('/metrics', async (request, reply) => {
      if (expected !== null && !bearerMatches(request.headers.authorization, expected)) {
        return reply.status(401).send({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'A valid metrics token is required',
            requestId: String(request.id),
          },
        });
      }
      const queues = await backlog.sample();
      return reply
        .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
        .header('Cache-Control', 'no-store')
        .send(metrics.render() + operational.render(queues));
    });
  }

  app.setGlobalPrefix(config.apiPrefix, { exclude: ['health', 'health/ready'] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new AllExceptionsFilter());
}

/**
 * The route *template* the request matched, or `undefined` for a 404. The
 * template is what makes the metric label set finite.
 */
function routeOf(request: FastifyRequest): string | undefined {
  return request.is404 ? undefined : request.routeOptions.url;
}

/**
 * The API answers JSON and never renders a document, so its own policy allows
 * nothing at all: a response that somehow ends up in a browser tab cannot load
 * a script, a frame or a form target. Swagger UI is a document, so when it is
 * served the policy relaxes to helmet's defaults (production) or is dropped
 * (development, where the UI is used interactively).
 */
function contentSecurityPolicy(config: AppConfigService): {
  contentSecurityPolicy?: false | { useDefaults: false; directives: Record<string, string[]> };
} {
  if (config.swaggerEnabled) {
    // Omitted rather than `undefined`: the plugin checks for the key.
    return config.isProduction ? {} : { contentSecurityPolicy: false };
  }
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
  };
}

/**
 * Compares digests rather than the strings: `timingSafeEqual` needs equal
 * lengths, and comparing hashes keeps the token's length out of the timing too.
 */
function bearerMatches(header: string | undefined, expected: string): boolean {
  const presented = header?.startsWith('Bearer ') === true ? header.slice('Bearer '.length) : '';
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}
