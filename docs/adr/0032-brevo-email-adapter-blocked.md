# 0032 — A Brevo email adapter, prepared and blocked until a persistent daily limit exists

- Status: accepted
- Date: 2026-12-28

## Context

Transactional email still goes only to `MockEmailAdapter` (S2-F6, ADR 0020).
The first real provider is Brevo, whose free plan allows 300 emails per day.
The outbox already gives us a stable reference (the notification id), dedupe
on `dedupeKey`, leases and bounded exponential retries. What it does not have
is a counter of what was sent today that survives a restart, and an in-memory
counter would reset on every deploy and let a retry storm burn the quota.

## Decision

- `BrevoEmailAdapter` (`apps/api/src/integrations/email-brevo/`) implements
  `EmailAdapter` over `POST https://api.brevo.com/v3/smtp/email` (fixed since ADR
  0033; redirects refused so the key never follows one) with an injected
  `HttpTransport` (default `fetch`) and an `AbortController` timeout.
- `parseBrevoConfig` validates `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (no
  reserved domains), `BREVO_SENDER_NAME` and
  `BREVO_TIMEOUT_MS` (1–30 s). Its errors name variables, never values.
- Outcomes are fixed codes only:

  | Brevo answer                                 | Reason                                           | Retried |
  | -------------------------------------------- | ------------------------------------------------ | ------- |
  | 2xx                                          | accepted, `messageId` when present (else `null`) | —       |
  | 401 / 403                                    | `provider_auth_failed`                           | no      |
  | other 4xx                                    | `provider_rejected`                              | no      |
  | `from` ≠ configured sender (no request made) | `sender_not_allowed`                             | no      |
  | 402                                          | `provider_quota_exceeded`                        | yes     |
  | 429                                          | `provider_rate_limited`                          | yes     |
  | 408, timeout                                 | `provider_timeout`                               | yes     |
  | 5xx, network error, other                    | `provider_unavailable`                           | yes     |

  Provider text, addresses, links, payloads and the key never reach an
  outcome, a log line or the ledger. Logs carry the reference, the code and
  the HTTP status.

- `NotificationsService` stores `provider_error` when an adapter throws,
  instead of the error's message, and treats the three refusals above as
  permanent like a hard bounce.
- The adapter is not bound: `IntegrationsModule` keeps `EMAIL_ADAPTER` on the
  mock, and `EMAIL_PROVIDER=brevo` is recognised but refused at boot in every
  environment until the persistent daily limiter lands. Nothing turns it on
  by itself.

## Consequences

- Delivery stays at least once, not exactly once. Brevo's `/smtp/email` has
  no idempotency key; the notification id travels as `X-Mailin-custom` (echoed
  in Brevo webhooks), so duplicates can be traced but not prevented: a
  timeout after Brevo accepted the message leads to a second send on retry.
- Bounces, complaints and Brevo's own webhooks are not handled yet.
- Brevo needs a verified sender (and, for good deliverability, SPF/DKIM on
  its domain); the configuration can check only the address format.
- Enabling real mode needs, in this order: a persistent per-day send counter
  that refuses before the quota (300/day on the free plan; done in ADR 0033),
  an explicit authorisation, binding the
  adapter in `IntegrationsModule` behind `EMAIL_PROVIDER=brevo`, and a secret
  in the deployment's secret manager (ADR 0014), never in the repository.
