import { describe, expect, it } from 'vitest';
import { BREVO_DEFAULT_BASE_URL, parseBrevoConfig } from './brevo.config';

const FAKE_KEY = 'xkeysib-fake-key-for-tests-only-0000';
const valid = { BREVO_API_KEY: FAKE_KEY, BREVO_SENDER_EMAIL: 'no-reply@qaflow.example.com' };

describe('parseBrevoConfig', () => {
  it('fills safe defaults', () => {
    expect(parseBrevoConfig(valid)).toEqual({
      apiKey: FAKE_KEY,
      senderEmail: 'no-reply@qaflow.example.com',
      baseUrl: BREVO_DEFAULT_BASE_URL,
      timeoutMs: 10_000,
    });
  });

  it('accepts a sender name, an https base URL and a bounded timeout', () => {
    expect(
      parseBrevoConfig({
        ...valid,
        BREVO_SENDER_NAME: 'QA Flow Hub',
        BREVO_BASE_URL: 'https://brevo.proxy.example.com/v3/',
        BREVO_TIMEOUT_MS: '5000',
      }),
    ).toMatchObject({
      senderName: 'QA Flow Hub',
      baseUrl: 'https://brevo.proxy.example.com/v3',
      timeoutMs: 5000,
    });
  });

  it.each([
    [{ BREVO_API_KEY: undefined }, /BREVO_API_KEY/],
    [{ BREVO_API_KEY: 'short' }, /BREVO_API_KEY/],
    [{ BREVO_API_KEY: 'xkeysib with spaces inside it' }, /BREVO_API_KEY/],
    [{ BREVO_SENDER_EMAIL: undefined }, /BREVO_SENDER_EMAIL/],
    [{ BREVO_SENDER_EMAIL: 'not-an-email' }, /BREVO_SENDER_EMAIL/],
    [{ BREVO_SENDER_EMAIL: 'no-reply@qa-flow-hub.local' }, /reserved domain/],
    [{ BREVO_SENDER_EMAIL: 'no-reply@mail.test' }, /reserved domain/],
    [{ BREVO_BASE_URL: 'http://api.brevo.com/v3' }, /https/],
    [{ BREVO_TIMEOUT_MS: '100' }, /BREVO_TIMEOUT_MS/],
    [{ BREVO_TIMEOUT_MS: '60000' }, /BREVO_TIMEOUT_MS/],
  ])('refuses %o', (override, error) => {
    expect(() => parseBrevoConfig({ ...valid, ...override })).toThrow(error);
  });

  it('never quotes the key in its error', () => {
    const key = 'xkeysib with secret material';
    expect(() => parseBrevoConfig({ ...valid, BREVO_API_KEY: key })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret material') }),
    );
  });
});
