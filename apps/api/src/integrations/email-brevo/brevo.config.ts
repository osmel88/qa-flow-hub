import { z } from 'zod';

/** Brevo's transactional API. Overridable only to another `https` origin. */
export const BREVO_DEFAULT_BASE_URL = 'https://api.brevo.com/v3';

/** Domains no real mailbox lives on: a sender there would only be refused. */
const RESERVED_SENDER_DOMAIN = /\.(local|localhost|test|invalid|example)$/i;

const brevoConfigSchema = z
  .object({
    BREVO_API_KEY: z.string().regex(/^\S{20,}$/, 'must be a provider API key'),
    BREVO_SENDER_EMAIL: z
      .string()
      .trim()
      .email('must be an email address')
      .refine(
        (email) => !RESERVED_SENDER_DOMAIN.test(email.slice(email.lastIndexOf('@') + 1)),
        'must be a sender verified in Brevo, not a reserved domain',
      ),
    BREVO_SENDER_NAME: z.string().trim().min(1).max(70).optional(),
    BREVO_BASE_URL: z
      .string()
      .url('must be a URL')
      .refine((url) => new URL(url).protocol === 'https:', 'must use https')
      .default(BREVO_DEFAULT_BASE_URL),
    BREVO_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
  })
  .transform((env) => ({
    apiKey: env.BREVO_API_KEY,
    senderEmail: env.BREVO_SENDER_EMAIL,
    ...(env.BREVO_SENDER_NAME === undefined ? {} : { senderName: env.BREVO_SENDER_NAME }),
    baseUrl: env.BREVO_BASE_URL.replace(/\/+$/, ''),
    timeoutMs: env.BREVO_TIMEOUT_MS,
  }));

export type BrevoConfig = z.output<typeof brevoConfigSchema>;

/**
 * Reads the Brevo settings for a future real mode. The error names the
 * variables and the rule, never a value: a rejected API key must not end up
 * in a boot log.
 */
export function parseBrevoConfig(env: Record<string, string | undefined>): BrevoConfig {
  const parsed = brevoConfigSchema.safeParse({
    BREVO_API_KEY: env['BREVO_API_KEY'],
    BREVO_SENDER_EMAIL: env['BREVO_SENDER_EMAIL'],
    BREVO_SENDER_NAME: env['BREVO_SENDER_NAME'],
    BREVO_BASE_URL: env['BREVO_BASE_URL'],
    BREVO_TIMEOUT_MS: env['BREVO_TIMEOUT_MS'],
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`Invalid Brevo configuration: ${problems.join('; ')}`);
  }
  return parsed.data;
}
