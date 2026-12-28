import { Logger } from '@nestjs/common';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailMessage } from '../adapter.contracts';
import {
  BREVO_FAILURES,
  BREVO_PERMANENT_FAILURES,
  BrevoEmailAdapter,
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from './brevo-email.adapter';
import { BrevoConfig } from './brevo.config';

const FAKE_KEY = 'xkeysib-fake-key-for-tests-only-0000';
const config: BrevoConfig = {
  apiKey: FAKE_KEY,
  senderEmail: 'no-reply@qaflow.example.com',
  senderName: 'QA Flow Hub',
  baseUrl: 'https://api.brevo.com/v3',
  timeoutMs: 1000,
};

const message = (overrides: Partial<EmailMessage> = {}): EmailMessage => ({
  to: 'ada@customer.example.com',
  from: 'no-reply@qaflow.example.com',
  subject: 'You were invited',
  text: 'Accept: https://app.example.com/accept?token=SECRET-TOKEN',
  html: '<a href="https://app.example.com/accept?token=SECRET-TOKEN">Accept</a>',
  reference: 'ntf_123',
  tags: { type: 'organization_invitation', organizationId: 'org_1' },
  ...overrides,
});

const answer = (status: number, body: unknown = {}): HttpResponse => ({
  status,
  json: () => Promise.resolve(body),
});

/** Everything sensitive a log line or an outcome must never carry. */
const SENSITIVE = [FAKE_KEY, 'ada@customer.example.com', 'customer.example.com', 'SECRET-TOKEN'];

describe('BrevoEmailAdapter', () => {
  let lines: string[];
  let requests: HttpRequest[];

  const adapter = (respond: (request: HttpRequest) => Promise<HttpResponse>) => {
    const transport: HttpTransport = (request) => {
      requests.push(request);
      return respond(request);
    };
    return new BrevoEmailAdapter(config, transport);
  };

  const expectNothingSensitive = (outcome: unknown) => {
    const seen = JSON.stringify(outcome) + lines.join('\n');
    for (const secret of SENSITIVE) expect(seen).not.toContain(secret);
  };

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  beforeEach(() => {
    lines = [];
    requests = [];
    const capture = (...args: unknown[]): void => {
      lines.push(args.map(String).join(' '));
    };
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(capture);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('posts the rendered message to /smtp/email with the key in a header', async () => {
    const outcome = await adapter(() =>
      Promise.resolve(answer(201, { messageId: '<202612281200.1@smtp-relay.mailin.fr>' })),
    ).send(message());

    expect(outcome).toEqual({
      accepted: true,
      messageId: '<202612281200.1@smtp-relay.mailin.fr>',
    });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request).toMatchObject({
      url: 'https://api.brevo.com/v3/smtp/email',
      method: 'POST',
      headers: { 'api-key': FAKE_KEY, 'content-type': 'application/json' },
    });
    expect(JSON.parse(request!.body)).toEqual({
      sender: { email: 'no-reply@qaflow.example.com', name: 'QA Flow Hub' },
      to: [{ email: 'ada@customer.example.com' }],
      subject: 'You were invited',
      textContent: 'Accept: https://app.example.com/accept?token=SECRET-TOKEN',
      htmlContent: '<a href="https://app.example.com/accept?token=SECRET-TOKEN">Accept</a>',
      tags: ['type:organization_invitation', 'organizationId:org_1'],
      headers: { 'X-Mailin-custom': 'ntf_123' },
    });
    expect(lines.join('\n')).toContain('ref=ntf_123');
    expectNothingSensitive(outcome);
  });

  it('omits the optional parts it was not given', async () => {
    const plain = new BrevoEmailAdapter(
      { ...config, senderName: undefined } as unknown as BrevoConfig,
      (request) => {
        requests.push(request);
        return Promise.resolve(answer(201, { messageId: 'id-1' }));
      },
    );
    const { html: _html, tags: _tags, ...rest } = message();
    await plain.send(rest);
    const body = JSON.parse(requests[0]!.body) as Record<string, unknown>;
    expect(body).not.toHaveProperty('htmlContent');
    expect(body['tags']).toEqual([]);
  });

  it('counts a 2xx without a readable id as accepted, with no id', async () => {
    for (const response of [
      answer(201, {}),
      answer(202, { messageId: 42 }),
      { status: 201, json: () => Promise.reject(new Error('not json')) },
    ]) {
      expect(await adapter(() => Promise.resolve(response)).send(message())).toEqual({
        accepted: true,
        messageId: null,
      });
    }
  });

  it.each([
    [400, BREVO_FAILURES.rejected, true],
    [404, BREVO_FAILURES.rejected, true],
    [422, BREVO_FAILURES.rejected, true],
    [401, BREVO_FAILURES.auth, true],
    [403, BREVO_FAILURES.auth, true],
    [402, BREVO_FAILURES.quota, false],
    [408, BREVO_FAILURES.timeout, false],
    [429, BREVO_FAILURES.rateLimited, false],
    [500, BREVO_FAILURES.unavailable, false],
    [503, BREVO_FAILURES.unavailable, false],
    [302, BREVO_FAILURES.unavailable, false],
  ])(
    'maps HTTP %i to %s (permanent: %s) without the provider text',
    async (status, reason, permanent) => {
      const providerText = {
        code: 'invalid_parameter',
        message: `email ada@customer.example.com is not valid for key ${FAKE_KEY}`,
      };
      const outcome = await adapter(() => Promise.resolve(answer(status, providerText))).send(
        message(),
      );

      expect(outcome).toEqual({ accepted: false, messageId: null, reason });
      expect(BREVO_PERMANENT_FAILURES.has(reason)).toBe(permanent);
      expect(lines.join('\n')).toContain(`reason=${reason} status=${status}`);
      expectNothingSensitive(outcome);
    },
  );

  it('turns network errors into a transient code, dropping their text', async () => {
    const outcome = await adapter(() =>
      Promise.reject(
        new Error(`connect ECONNREFUSED https://api.brevo.com api-key=${FAKE_KEY} SECRET-TOKEN`),
      ),
    ).send(message());

    expect(outcome).toEqual({
      accepted: false,
      messageId: null,
      reason: BREVO_FAILURES.unavailable,
    });
    expectNothingSensitive(outcome);
  });

  it('aborts a request that outlives the timeout', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = adapter(
      (request) =>
        new Promise((_resolve, reject) => {
          signal = request.signal;
          request.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    ).send(message());

    await vi.advanceTimersByTimeAsync(config.timeoutMs);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({
      accepted: false,
      messageId: null,
      reason: BREVO_FAILURES.timeout,
    });
  });

  it('refuses any sender other than the configured one, without calling Brevo', async () => {
    const outcome = await adapter(() => Promise.resolve(answer(201))).send(
      message({ from: 'ceo@other.example.com' }),
    );
    expect(outcome).toEqual({ accepted: false, messageId: null, reason: BREVO_FAILURES.sender });
    expect(requests).toHaveLength(0);
    expect(lines.join('\n')).not.toContain('other.example.com');
  });
});
