import { Logger } from '@nestjs/common';
import { EmailAdapter, EmailDeliveryOutcome, EmailMessage } from '../adapter.contracts';
import { BrevoConfig } from './brevo.config';

export interface HttpRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  json(): Promise<unknown>;
}

/** The only network seam: tests pass a fake, production would pass `fetch`. */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

export const fetchTransport: HttpTransport = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal: request.signal,
  });
  return { status: response.status, json: () => response.json() };
};

/**
 * Failure reasons this adapter returns. Fixed codes on purpose: they are what
 * the ledger stores and what a log line shows, so no provider text, address,
 * link or token can reach either.
 */
export const BREVO_FAILURES = {
  /** 401/403: the key is wrong, revoked or not allowed from this IP. */
  auth: 'provider_auth_failed',
  /** Other 4xx: Brevo refused this message; sending it again will not help. */
  rejected: 'provider_rejected',
  /** `from` is not the configured, verified sender. */
  sender: 'sender_not_allowed',
  /** 429: too many requests. */
  rateLimited: 'provider_rate_limited',
  /** 402: the account has no sending credit left (e.g. the daily free quota). */
  quota: 'provider_quota_exceeded',
  /** 5xx, network errors and unexpected statuses. */
  unavailable: 'provider_unavailable',
  /** No answer within the configured timeout, or 408. */
  timeout: 'provider_timeout',
} as const;

/** The reasons a retry cannot fix; the outbox stops retrying them. */
export const BREVO_PERMANENT_FAILURES: ReadonlySet<string> = new Set([
  BREVO_FAILURES.auth,
  BREVO_FAILURES.rejected,
  BREVO_FAILURES.sender,
]);

/**
 * Transactional email through Brevo's HTTP API (`POST /smtp/email`). Prepared,
 * not active: `IntegrationsModule` still binds `EMAIL_ADAPTER` to the mock, and
 * `EMAIL_PROVIDER=brevo` is refused at boot until a persistent daily send
 * limiter protects the free tier (300 emails/day). See ADR 0032.
 *
 * `send` never throws and never returns provider text: every outcome is a
 * fixed reason code. The notification id travels as `X-Mailin-custom`, which
 * Brevo echoes in its webhooks. Brevo offers no idempotency key on this
 * endpoint, so a retry after a timeout may deliver twice: at least once, not
 * exactly once.
 */
export class BrevoEmailAdapter implements EmailAdapter {
  readonly provider = 'brevo';
  private readonly logger = new Logger(BrevoEmailAdapter.name);

  constructor(
    private readonly config: BrevoConfig,
    private readonly transport: HttpTransport = fetchTransport,
  ) {}

  async send(message: EmailMessage): Promise<EmailDeliveryOutcome> {
    if (message.from.trim().toLowerCase() !== this.config.senderEmail.toLowerCase()) {
      return this.refused(message, BREVO_FAILURES.sender);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.transport({
        url: `${this.config.baseUrl}/smtp/email`,
        method: 'POST',
        headers: {
          'api-key': this.config.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(this.payload(message)),
        signal: controller.signal,
      });

      if (response.status >= 200 && response.status < 300) {
        const messageId = await this.messageIdOf(response);
        this.logger.log(`Brevo email accepted: ref=${message.reference} status=${response.status}`);
        return { accepted: true, messageId };
      }
      return this.refused(message, reasonFor(response.status), response.status);
    } catch {
      // The error may quote the request (URL, headers): only its kind is kept.
      return this.refused(
        message,
        controller.signal.aborted ? BREVO_FAILURES.timeout : BREVO_FAILURES.unavailable,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private payload(message: EmailMessage): Record<string, unknown> {
    return {
      sender: {
        email: this.config.senderEmail,
        ...(this.config.senderName === undefined ? {} : { name: this.config.senderName }),
      },
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text,
      ...(message.html === undefined ? {} : { htmlContent: message.html }),
      tags: Object.entries(message.tags ?? {}).map(([key, value]) => `${key}:${value}`),
      headers: { 'X-Mailin-custom': message.reference },
    };
  }

  /** Brevo answers `201 {"messageId":"<…@smtp-relay.mailin.fr>"}`; anything else is no id. */
  private async messageIdOf(response: HttpResponse): Promise<string | null> {
    try {
      const body = await response.json();
      if (typeof body === 'object' && body !== null && 'messageId' in body) {
        const { messageId } = body;
        if (typeof messageId === 'string' && messageId.length > 0 && messageId.length <= 255) {
          return messageId;
        }
      }
    } catch {
      // An unreadable body does not undo an accepted send.
    }
    return null;
  }

  private refused(message: EmailMessage, reason: string, status?: number): EmailDeliveryOutcome {
    this.logger.warn(
      `Brevo email not accepted: ref=${message.reference} reason=${reason}${
        status === undefined ? '' : ` status=${status}`
      }`,
    );
    return { accepted: false, messageId: null, reason };
  }
}

function reasonFor(status: number): string {
  if (status === 401 || status === 403) return BREVO_FAILURES.auth;
  if (status === 402) return BREVO_FAILURES.quota;
  if (status === 408) return BREVO_FAILURES.timeout;
  if (status === 429) return BREVO_FAILURES.rateLimited;
  if (status >= 400 && status < 500) return BREVO_FAILURES.rejected;
  return BREVO_FAILURES.unavailable;
}
