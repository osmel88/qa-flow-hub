# 0033 — A persistent, account-wide email send quota

- Status: accepted
- Date: 2026-12-28

## Context

ADR 0032 prepared a Brevo adapter and kept it blocked until the free plan's
cap (300 emails a day, for the whole account) was protected by something that
survives restarts and is shared by every API replica. An in-memory counter
resets on every deploy and counts per process; counting only successes lets a
burst of timeouts — which Brevo may have accepted — overrun the cap.

## Decision

- **Storage.** `email_send_reservations` (migration
  `20270822100000_email_send_quota`, additive): one row per attempt, with the
  provider and the database time it was reserved. Global on purpose: one
  provider account serves every organization. The runtime role
  `qaflow_app` has no grant on the table (the default privileges are revoked)
  and RLS without a policy hides it anyway.
- **One entry point.** `reserve_email_send(provider, limit, windowSeconds)`,
  `SECURITY DEFINER`, executable by `qaflow_app`:
  1. accepts only the authorised account and its policy (`brevo`, 300,
     86 400 s), written as constants in the function body (migration
     `20270829100000_email_send_quota_fixed_policy`); any other provider,
     a higher or lower limit or another window raises before the lock, the
     prune or the insert, so a caller cannot widen the quota. `qaflow_app`
     does not own the function and cannot redefine it;
  2. takes `pg_advisory_xact_lock` on the provider, so every replica queues on
     the same lock and two reservations never share the last slot;
  3. reads `clock_timestamp()` after the lock: the database clock, the same
     for every replica, and unaffected by a restart;
  4. counts the rows in the closed window `[now − window, now]`; below the
     limit it inserts one and grants, otherwise it returns `retryAt`, the
     moment the oldest counted row leaves the window (+1 ms);
  5. prunes rows older than the window plus a day.
     There is no read, reset or release function, and no endpoint.
- **Policy.** `BrevoEmailAdapter.quota`, equal to the database's, is 300 per
  86 400 s: at most 300 in _any_ rolling 24 h, stricter than a calendar day.
  Adapters without `quota` (the mock) never reserve.
- **Outbox.** `NotificationsService.attempt` reserves after the skip rules
  and before `send`. A reservation is never given back, so a timeout, a 5xx
  or a crash after it still counts.
  - Refused → `markDeferred`: status and `attempts` unchanged (no retry
    spent), `leaseUntil = retryAt` keeps every worker away, a failed row's
    `nextAttemptAt` moves to the same instant; `failureReason =
email_quota_exhausted`; metric `quota_deferred`.
  - The quota cannot be read (database error) → nothing is sent, the row is
    deferred by `NOTIFICATIONS_RETRY_BASE_MS` with `email_quota_unavailable`.
    Fail-closed.
  - Dedupe, leases and the claim function are unchanged: a deferred row is
    simply not due until its lease ends.
- **Adapter hardening.** The URL is fixed to `https://api.brevo.com/v3`
  (no `BREVO_BASE_URL`); requests use `redirect: 'error'`; the timeout covers
  the body read too (an accepted send whose body stalls keeps
  `accepted: true` with no id, instead of being retried into a duplicate);
  `fetchTransport` reads the body chunk by chunk and cancels the stream past
  2048 bytes or on the deadline (`readBounded`), so it is never buffered
  whole; `messageId` is kept only if it matches Brevo's
  `<local@…mailin.fr|brevo.com|sendinblue.com>` shape, otherwise (or with an
  oversized body) it is stored as null and the send still counts as accepted.

## Consequences

- `EMAIL_PROVIDER=brevo` is still refused at boot and `EMAIL_ADAPTER` is
  still the mock; enabling Brevo needs an explicit authorisation, binding the
  adapter and a secret in the secret manager (ADR 0014).
- The lock serialises reservations per provider; each holds it for one short
  statement, far below the outbox's throughput.
- Deferred rows wait up to 24 h; they appear as `pending` (or `failed`) with
  the quota reason in the ledger. No alert or email is raised for it.
- The count is conservative: reservations of attempts that never reached
  Brevo (network down) still consume quota until they age out.
