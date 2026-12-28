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
  MAX_BODY_BYTES,
  readBounded,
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

/**
 * A fake response stream: serves `chunks` one per pull, then either ends or,
 * with `forever`, keeps serving the last one. Records pulls and cancellation.
 */
const body = (chunks: Array<string | Uint8Array>, mode: 'end' | 'forever' | 'stall' = 'end') => {
  const bytes = chunks.map((c) => (typeof c === 'string' ? new TextEncoder().encode(c) : c));
  const seen = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulls += 1;
        const next = bytes[seen.pulls - 1];
        if (next !== undefined) controller.enqueue(next);
        else if (mode === 'forever') controller.enqueue(bytes[bytes.length - 1]!);
        else if (mode === 'stall') return new Promise<void>(() => undefined);
        else controller.close();
        return undefined;
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
};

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
    vi.unstubAllGlobals();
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

  describe('readBounded', () => {
    const live = () => new AbortController().signal;

    it('joins a fragmented body, multi-byte characters split across chunks', async () => {
      const euro = new TextEncoder().encode('{"a":"€"}');
      const { stream, seen } = body([euro.slice(0, 6), euro.slice(6, 7), euro.slice(7)]);
      expect(await readBounded(stream, MAX_BODY_BYTES, live())).toBe('{"a":"€"}');
      expect(seen.cancelled).toBe(false);
    });

    it('reads a body of exactly the cap', async () => {
      const { stream } = body(['x'.repeat(1024), 'x'.repeat(1024)]);
      expect(await readBounded(stream, MAX_BODY_BYTES, live())).toHaveLength(2048);
    });

    it('cancels the stream as soon as the cap is passed, without reading the rest', async () => {
      const { stream, seen } = body(['x'.repeat(512)], 'forever');
      await expect(readBounded(stream, MAX_BODY_BYTES, live())).rejects.toThrow('too large');
      expect(seen.cancelled).toBe(true);
      expect(seen.pulls).toBe(5);
    });

    it('cancels a stalled stream when the deadline aborts', async () => {
      const { stream, seen } = body(['{"messageId":'], 'stall');
      const controller = new AbortController();
      const reading = readBounded(stream, MAX_BODY_BYTES, controller.signal);
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      await expect(reading).rejects.toThrow('aborted');
      expect(seen.cancelled).toBe(true);
    });
  });

  describe('fetchTransport (global fetch faked)', () => {
    const fakeFetch = (status: number, stream: ReadableStream<Uint8Array>) => {
      const fetch = vi.fn((_url: string, _init: RequestInit) =>
        Promise.resolve(new Response(stream, { status })),
      );
      vi.stubGlobal('fetch', fetch);
      return fetch;
    };

    it('reads an id from a normal body, posting once with redirects refused', async () => {
      const fetch = fakeFetch(201, body([`{"messageId":"${BREVO_ID}"}`]).stream);
      const outcome = await new BrevoEmailAdapter(config).send(message());
      expect(outcome).toEqual({ accepted: true, messageId: BREVO_ID });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]![0]).toBe('https://api.brevo.com/v3/smtp/email');
      expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'error' });
    });

    it('keeps a 2xx with an oversized body accepted, with no id, and stops reading', async () => {
      const { stream, seen } = body(
        [`{"messageId":"${BREVO_ID}","pad":"`, 'x'.repeat(700)],
        'forever',
      );
      const fetch = fakeFetch(201, stream);
      expect(await new BrevoEmailAdapter(config).send(message())).toEqual({
        accepted: true,
        messageId: null,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(seen.cancelled).toBe(true);
      expect(seen.pulls).toBeLessThanOrEqual(5);
    });

    it('keeps a 2xx whose body stalls accepted at the deadline, cancelling the stream', async () => {
      const { stream, seen } = body(['{"messageId":'], 'stall');
      const fetch = fakeFetch(201, stream);
      const outcome = await new BrevoEmailAdapter({ ...config, timeoutMs: 50 }).send(message());
      expect(outcome).toEqual({ accepted: true, messageId: null });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(seen.cancelled).toBe(true);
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
