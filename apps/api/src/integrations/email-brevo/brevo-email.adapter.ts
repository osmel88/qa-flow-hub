import { Logger } from '@nestjs/common';
import {
  EmailAdapter,
  EmailDeliveryOutcome,
  EmailMessage,
  EmailSendQuotaPolicy,
} from '../adapter.contracts';
import { BREVO_API_URL, BrevoConfig } from './brevo.config';

export interface HttpRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  /** Always `error`: following a redirect would resend the `api-key` header. */
  redirect: 'error';
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  text(): Promise<string>;
}

/** The only network seam: tests pass a fake, production would pass `fetch`. */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/** Longest response body ever read; Brevo's answer is under 100 bytes. */
export const MAX_BODY_BYTES = 2048;

/**
 * Reads at most `maxBytes` of `body`, chunk by chunk. Past the cap, or when
 * `signal` aborts, it cancels the stream (closing the socket) and rejects, so
 * an oversized or stalled answer is never buffered whole.
 */
export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  if (body === null) return '';
  const reader = body.getReader();
  const cancel = (): void => {
    reader.cancel().catch(() => undefined);
  };
  if (signal.aborted) {
    cancel();
    throw new Error('aborted');
  }
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('aborted');
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        cancel();
        throw new Error('body too large');
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export const fetchTransport: HttpTransport = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: request.redirect,
    signal: request.signal,
  });
  return {
    status: response.status,
    text: () => readBounded(response.body, MAX_BODY_BYTES, request.signal),
  };
};

/**
 * Brevo's free plan: 300 emails a day for the whole account. Enforced as at
 * most 300 reservations in any rolling 24 h window, which is stricter than a
 * calendar day and so never exceeds it. The database owns this policy too:
 * `reserve_email_send` refuses any other provider, limit or window.
 */
export const BREVO_FREE_TIER_QUOTA: EmailSendQuotaPolicy = { limit: 300, windowSeconds: 86_400 };

/**
 * Brevo's ids look like `<202612281200.12345678901@smtp-relay.mailin.fr>`.
 * Anything else is dropped rather than stored: the ledger keeps an opaque
 * provider id, never text an answer could smuggle in (an address, a link).
 */
const BREVO_MESSAGE_ID =
  /^<[0-9A-Za-z.-]{1,128}@(?:[0-9a-z-]{1,63}\.){0,4}(?:mailin\.fr|brevo\.com|sendinblue\.com)>$/;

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
  /** 5xx, network errors, redirects and unexpected statuses. */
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
 * `EMAIL_PROVIDER=brevo` is refused at boot until a future, explicit
 * authorisation. `quota` makes the outbox reserve a slot of the persistent
 * send quota before every call (ADR 0032, ADR 0033).
 *
 * `send` never throws and never returns provider text: every outcome is a
 * fixed reason code. The notification id travels as `X-Mailin-custom`, which
 * Brevo echoes in its webhooks. Brevo offers no idempotency key on this
 * endpoint, so a retry after a timeout may deliver twice: at least once, not
 * exactly once.
 */
export class BrevoEmailAdapter implements EmailAdapter {
  readonly provider = 'brevo';
  readonly quota = BREVO_FREE_TIER_QUOTA;
  private readonly logger = new Logger(BrevoEmailAdapter.name);

  constructor(
    private readonly config: BrevoConfig,
    private readonly transport: HttpTransport = fetchTransport,
  ) {}

  async send(message: EmailMessage): Promise<EmailDeliveryOutcome> {
    if (message.from.trim().toLowerCase() !== this.config.senderEmail.toLowerCase()) {
      return this.refused(message, BREVO_FAILURES.sender);
    }

    // One deadline for the whole exchange, body included: a server that sends
    // headers and then stalls must not hold the worker's lease.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const deadline = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('deadline')), {
        once: true,
      });
    });
    deadline.catch(() => undefined);
    const beforeDeadline = <T>(work: Promise<T>): Promise<T> => {
      work.catch(() => undefined);
      return Promise.race([work, deadline]);
    };

    try {
      const response = await beforeDeadline(
        this.transport({
          url: `${BREVO_API_URL}/smtp/email`,
          method: 'POST',
          headers: {
            'api-key': this.config.apiKey,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(this.payload(message)),
          redirect: 'error',
          signal: controller.signal,
        }),
      );

      if (response.status >= 200 && response.status < 300) {
        // Accepted already: a body that is late or unreadable costs the id,
        // not the delivery, so it is not retried into a duplicate.
        const messageId = await this.messageIdOf(() => beforeDeadline(response.text()));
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
  private async messageIdOf(read: () => Promise<string>): Promise<string | null> {
    try {
      const text = await read();
      if (Buffer.byteLength(text) > MAX_BODY_BYTES) return null;
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && 'messageId' in parsed) {
        const { messageId } = parsed;
        if (typeof messageId === 'string' && BREVO_MESSAGE_ID.test(messageId)) {
          return messageId;
        }
      }
    } catch {
      // A late or unreadable body does not undo an accepted send.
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
