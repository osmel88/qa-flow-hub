import { Logger } from '@nestjs/common';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailMessage } from '../adapter.contracts';
import {
  BREVO_FAILURES,
  BREVO_FREE_TIER_QUOTA,
  BREVO_PERMANENT_FAILURES,
  BrevoEmailAdapter,
  HttpRequest,
  HttpResponse,
  HttpTransport,
} from './brevo-email.adapter';
import { BrevoConfig } from './brevo.config';

const FAKE_KEY = 'xkeysib-fake-key-for-tests-only-0000';
const BREVO_ID = '<202612281200.12345678901@smtp-relay.mailin.fr>';
const config: BrevoConfig = {
  apiKey: FAKE_KEY,
  senderEmail: 'no-reply@qaflow.example.com',
  senderName: 'QA Flow Hub',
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
  text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
});

/** Everything sensitive a log line or an outcome must never carry. */
const SENSITIVE = [FAKE_KEY, 'ada@customer.example.com', 'customer.example.com', 'SECRET-TOKEN'];

describe('BrevoEmailAdapter', () => {
  let lines: string[];
  let requests: HttpRequest[];

  const adapter = (
    respond: (request: HttpRequest) => Promise<HttpResponse>,
    settings: BrevoConfig = config,
  ) => {
    const transport: HttpTransport = (request) => {
      requests.push(request);
      return respond(request);
    };
    return new BrevoEmailAdapter(settings, transport);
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

  it('declares the free-tier quota the outbox reserves against', () => {
    expect(adapter(() => Promise.resolve(answer(201))).quota).toEqual({
      limit: 300,
      windowSeconds: 86_400,
    });
    expect(BREVO_FREE_TIER_QUOTA).toEqual({ limit: 300, windowSeconds: 86_400 });
  });

  it('posts to Brevo only, refusing redirects, with the key in a header', async () => {
    const outcome = await adapter(() => Promise.resolve(answer(201, { messageId: BREVO_ID }))).send(
      message(),
    );

    expect(outcome).toEqual({ accepted: true, messageId: BREVO_ID });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request).toMatchObject({
      url: 'https://api.brevo.com/v3/smtp/email',
      method: 'POST',
      redirect: 'error',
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
    const { senderName: _name, ...plainConfig } = config;
    const { html: _html, tags: _tags, ...plain } = message();
    await adapter(() => Promise.resolve(answer(201, { messageId: BREVO_ID })), plainConfig).send(
      plain,
    );
    const body = JSON.parse(requests[0]!.body) as Record<string, unknown>;
    expect(body).not.toHaveProperty('htmlContent');
    expect(body['sender']).toEqual({ email: 'no-reply@qaflow.example.com' });
    expect(body['tags']).toEqual([]);
  });

  it.each([
    ['<202612281200.1@smtp-relay.mailin.fr>', true],
    ['<abc-1.2@relay.brevo.com>', true],
    ['<1.2@smtp.sendinblue.com>', true],
    ['202612281200.1@smtp-relay.mailin.fr', false],
    ['<ada+tag@customer.example.com>', false],
    ['<1@mailin.fr.evil.example.com>', false],
    ['<https://app.example.com/accept?token=SECRET-TOKEN>', false],
    [`<${'x'.repeat(129)}@smtp-relay.mailin.fr>`, false],
    ['', false],
  ])('keeps %j as the provider id: %s', async (messageId, kept) => {
    const outcome = await adapter(() => Promise.resolve(answer(201, { messageId }))).send(
      message(),
    );
    expect(outcome).toEqual({ accepted: true, messageId: kept ? messageId : null });
  });

  it('counts a 2xx without a readable id as accepted, with no id', async () => {
    for (const response of [
      answer(201, {}),
      answer(202, { messageId: 42 }),
      answer(201, 'not json'),
      answer(201, JSON.stringify({ messageId: BREVO_ID, pad: 'x'.repeat(4096) })),
      { status: 201, text: () => Promise.reject(new Error('socket hang up')) },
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

  it('turns network and redirect errors into a transient code, dropping their text', async () => {
    const outcome = await adapter(() =>
      Promise.reject(
        new TypeError(`redirect mode is set to error: https://api.brevo.com api-key=${FAKE_KEY}`),
      ),
    ).send(message());

    expect(outcome).toEqual({
      accepted: false,
      messageId: null,
      reason: BREVO_FAILURES.unavailable,
    });
    expectNothingSensitive(outcome);
  });

  it('times out a transport that ignores the abort signal', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = adapter((request) => {
      signal = request.signal;
      return new Promise<HttpResponse>(() => undefined);
    }).send(message());

    await vi.advanceTimersByTimeAsync(config.timeoutMs);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({
      accepted: false,
      messageId: null,
      reason: BREVO_FAILURES.timeout,
    });
  });

  it('bounds the body read by the same deadline, keeping the accepted send', async () => {
    vi.useFakeTimers();
    const pending = adapter(() =>
      Promise.resolve({ status: 201, text: () => new Promise<string>(() => undefined) }),
    ).send(message());

    await vi.advanceTimersByTimeAsync(config.timeoutMs);
    expect(await pending).toEqual({ accepted: true, messageId: null });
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
