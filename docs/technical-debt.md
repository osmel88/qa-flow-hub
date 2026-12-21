# Technical debt and known limitations

Every entry here is a **conscious** decision, not an oversight. Each states what
is missing, why it was acceptable for the MVP, what it costs, and what would
trigger paying it off.

The list is maintained as the project grows; entries are added in the phase that
creates them. Resolved entries are **kept, not deleted**: the decision that was
reversed is more instructive than the one that stood, and a deleted entry is how
a project forgets that it once shipped without Row Level Security.

## Status at the close of the MVP

| #   | Entry                                                   | Status                                  | Blocked on                      |
| --- | ------------------------------------------------------- | --------------------------------------- | ------------------------------- |
| 1   | Rate limiting is per process                            | open, by decision (S2-F10)              | Redis, only with approval       |
| 2   | Attachments store metadata only                         | open                                    | object storage                  |
| 3   | No background job runner                                | open                                    | first slow operation            |
| 4   | No email delivery                                       | open                                    | email provider                  |
| 5   | No Row Level Security                                   | **resolved**                            | —                               |
| 6   | `exactOptionalPropertyTypes` disabled                   | **resolved**                            | —                               |
| 7   | ESLint without type information                         | **resolved**, with a remainder in tests | Zod-parsed test responses       |
| 8   | `react-router` advisory                                 | **resolved** upstream                   | —                               |
| 9   | `@scarf/scarf` install script denied                    | intentional, permanent                  | —                               |
| 10  | Invitation tokens in the response                       | open                                    | email provider                  |
| 11  | Audit immutability only in code                         | **resolved**                            | external store, for the owner   |
| 12  | Lazy invitation expiry                                  | open                                    | job runner                      |
| 13  | Single OpenAPI version                                  | open                                    | first external consumer         |
| 14  | Links have no foreign keys                              | open, by design                         | integrity job                   |
| 15  | Deleted entities keep their links                       | **resolved**                            | —                               |
| 16  | Dashboard aggregates per request                        | open                                    | measured p95                    |
| 17  | Coverage counts links, not intent                       | open                                    | customer reporting              |
| 18  | Noop integration adapters                               | open                                    | first Jira customer             |
| 19  | No audit retention policy                               | open                                    | table size or compliance export |
| 20  | Refresh token body transport                            | open                                    | scoped API keys                 |
| 21  | Project roles not enforced                              | **resolved**                            | —                               |
| 22  | Project roles do not restrict reading                   | open                                    | a customer needing it           |
| 23  | Roles guard fails open on project routes                | **resolved** (PR #1 security round)     | —                               |
| 24  | Three dependency advisories                             | open, unreachable                       | upstream peer ranges            |
| 25  | Intermittent logout on full page loads                  | open, not reproducible                  | instrumentation                 |
| 26  | Destructive actions that only exist in the API          | open, partly closed                     | product decision per entity     |
| 27  | Integration settings without a credential store (S2-F1) | open, by design                         | S2-F4                           |

Seven of the twenty-seven are closed, five of them during this delivery. The ones
that are **not** blocked on a product decision or a third party — 14, 16, 17, 19,
22, 23, 25 and the remainder of 7 — are the honest backlog of this codebase.

---

## 1. Rate limiting is per process

`@fastify/rate-limit` uses an in-memory store
(`apps/api/src/main.ts`). With N API replicas the effective limit is N × `RATE_LIMIT_MAX`.

- **Why acceptable now:** a single instance, and the limiter's job in the MVP is
  to stop naive abuse and brute force, not to enforce a commercial quota. Login
  brute-force protection does _not_ rely on it: failed attempts are counted per
  user in the database.
- **Cost:** the published limit is not exact under horizontal scaling.
- **Trigger to fix:** the second API replica. Requires a shared store — the
  first genuinely good reason to introduce Redis, which the product owner asked
  to be consulted about before adding.
- **Found in S2-F7:** the plugin's rejection is not a `DomainError`, so
  `AllExceptionsFilter` reports it as `500 INTERNAL_ERROR` instead of `429`,
  and the web shows "An unexpected error occurred". The full Playwright suite
  (9 specs, one browser, ~50 s) now exceeds the default 300 requests/min, so
  CI and local E2E runs set `RATE_LIMIT_MAX=2000`. Mapping the plugin error to
  `RateLimitedError` (429 + `Retry-After`) is a small fix for the hardening
  phase (S2-F10).
- **S2-F10 decision (option A, no Redis):** the per-instance store stays.
  The 429 mapping is fixed (`RATE_LIMITED` + `Retry-After`), credential
  endpoints (`/auth/login`, `/auth/register`, `/auth/refresh`) get their own
  stricter per-address budget (`AUTH_RATE_LIMIT_*`), the key is the address
  `TRUST_PROXY` resolves, and `docs/deployment.md` documents the edge limit
  that does not scale with the replica count. Re-open with a shared store
  only if a limit must be exact across replicas (a commercial quota, S2-F11).

## 2. Attachments store metadata only — closed in S2-F7

`AttachmentMetadata` recorded file name, size, MIME type, checksum and a
`storageKey`, but nothing was uploaded anywhere.

- **Resolution (S2-F7):** uploads, downloads and deletes exist behind a
  `StorageProvider` port with a local-disk implementation. What remains — no
  object storage, no signed URLs, no quotas — is entry 33.

## 3. No background job runner — partially resolved (S3-F5)

S3-F5 added the first background loop: `NotificationOutboxWorker`, an
in-process interval that drains the notification outbox (ADR 0020). It is not
a general job runner: imports and syncs still run inside the request, and there
is no scheduling, priority or dead-letter queue beyond what the outbox needs.

Originally: everything happens inside the request.

- **Why acceptable now:** no operation in the MVP is slow enough to need
  deferring.
- **Cost:** the first import from CSV or TestRail, or the first Jira sync, will
  not fit in a request.
- **Trigger to fix:** any feature that takes more than ~2 seconds or calls a
  third party.

## 4. No email delivery

Invitations are created, stored and can be accepted, but nothing is sent. The
seam is documented where the invitation is created.

- **Why acceptable now:** explicitly out of scope for this version.
- **Cost:** an invited user must receive the link out of band.
- **Trigger to fix:** onboarding a team that is not sitting in the same room.

## 5. PostgreSQL Row Level Security is not enabled — resolved

Tenant isolation now has two layers. The first is unchanged: guards plus
`TenantAwareRepository`, which adds `organizationId` to every where clause. The
second is the database:

- the API connects at runtime as `qaflow_app`, a role that **owns nothing** and
  holds only row-level privileges, because PostgreSQL exempts a table's owner
  from its policies. Migrations, the seed and the test harness keep using the
  owner through `DATABASE_MIGRATION_URL`;
- every functional table has a `tenant_isolation` policy comparing
  `organizationId` with `current_setting('app.current_organization', true)`,
  which is NULL when unset — so a query that announces nothing reads nothing;
- the setting is applied **inside the transaction that carries the query**
  (`set_config(..., TRUE)`, batched by the `row-level-security` client
  extension). Per-connection would have been the leak the layer exists to
  prevent, because Prisma pools connections;
- `qaflow_app` also lacks `UPDATE`/`DELETE` on `audit_logs`, which closes the
  remainder of entry 11: it cannot disable the append-only triggers either.
- **Verified by** `apps/api/test/rls.int-spec.ts`, which logs in as `qaflow_app`
  and shows that an unfiltered query returns nothing, a cross-tenant read is
  empty, and cross-tenant `UPDATE`/`DELETE` change zero rows.

**What is deliberately not covered:** `users`, `sessions`, `organizations`,
`organization_members` and `organization_invitations` have no policy. They are
read before an organization exists in the request — logging in, listing your
organizations, previewing an invitation — so a policy keyed on the active
organization could only be satisfied by turning it off in those paths, which is
worse than not having it. Their isolation stays in the repository layer, covered
by `test/tenancy.int-spec.ts`.

- **Trigger to revisit:** a policy for those five tables keyed on the
  authenticated user rather than the organization, if an audit asks for it.

## 6. `exactOptionalPropertyTypes` is disabled — **resolved**

Enabled in `packages/config/tsconfig.base.json`. The prediction recorded here —
noise from Prisma and Zod, no real defects — was wrong: the whole monorepo
produced **6** errors, and four of them were places where "absent" and
"explicitly undefined" genuinely differ (a Fastify plugin that checks for the
key's presence, a Prisma `where` where `undefined` silently means "no filter").
The reason the number was small is that the codebase already spread optional
fields conditionally; the flag now enforces the convention instead of trusting
it.

## 7. ESLint does not use type information — **resolved**

`packages/config/eslint.base.js` uses `recommendedTypeChecked` with
`projectService`, so `no-floating-promises`, `no-misused-promises`,
`no-unsafe-enum-comparison` and the `no-unsafe-*` family are on.

What it caught: a status-code `switch` comparing a plain `number` against
`HttpStatus` members — reading as exhaustive while several cases could never
match — four type assertions that asserted nothing, and an assertion on
`String(requestBody)` that would have passed whatever the body contained.

### Remaining: the integration suite asserts on `any`

The `no-unsafe-*` rules are off for `apps/api/test/**` and `*.test.ts(x)`.
`response.json()` returns `any`, and ~780 of the 822 initial errors were that
single fact repeated. Casting each one would assert types nobody verified.

- **Cost:** a renamed response field does not fail the linter in tests, only the
  assertion that reads it.
- **Trigger to fix:** parse responses through the shared Zod contracts in the
  test helper. That types them _and_ fails on contract drift, which is strictly
  better than casts — it is a change to ~800 assertions, so it belongs in its
  own piece of work.
- Tooling files (`*.config.ts`, `eslint.config.js`, `playwright.config.ts`) have
  type-checked rules disabled: they sit outside every tsconfig by design.

## 8. `react-router` advisory GHSA-qwww-vcr4-c8h2 — resolved

The RSC-mode advisory was never reachable here (this is a pure client-side SPA
with no RSC handler), and the entry existed because the only fix at the time was
a major published three days earlier. `react-router-dom@7.18.2` now carries the
fix inside the 7.x line, so `npm audit` no longer reports it and no major upgrade
was needed.

The lesson worth keeping: the advisory was aged out rather than patched in a
hurry, which was the right call _because_ the reachability analysis said so. The
same reasoning does not license ignoring an advisory whose path is reachable —
see entry 24.

## 9. `@scarf/scarf` install script is denied

npm 11 requires install scripts to be allow-listed (`allowScripts` in the root
`package.json`). Six packages are approved because they need it (Prisma, SWC,
argon2, esbuild). `@scarf/scarf`, which reports installation telemetry, is
deliberately **not** approved.

- **Cost:** `npm install` prints a warning on every run.
- **Assessment:** the warning is the correct outcome. It is documented here so
  that nobody "fixes" it by approving the package.

## 10. Invitation tokens are returned in the API response

There is no email provider, so `POST /organizations/current/invitations` returns
the plaintext token and an `acceptUrl` in its response body. It is the only way
the inviter can pass the link to the invitee today.

- **Cost:** the token appears in the inviter's browser and in any log that
  records response bodies. It is single-use, expiring and bound to one email
  address, so the blast radius is one pending invitation — but a token that
  grants organization access should not travel this way.
- **Assessment:** acceptable for an MVP with no real users. Not acceptable in
  production.
- **Trigger to fix:** wiring the email provider described in
  [`integrations-roadmap.md`](integrations-roadmap.md). Removing `token` and
  `acceptUrl` from `CreatedInvitationView` is the definition of done.

## 11. Audit immutability is enforced only in application code — resolved

`AuditService` still has no `update` or `delete` method, and PostgreSQL now
enforces the same rule regardless of who is connected: three triggers on
`audit_logs` reject `UPDATE`, `DELETE` and `TRUNCATE` with
`audit_logs is append-only` (migration `20260816135824_audit_log_append_only`).
`TRUNCATE` has its own statement-level trigger because row triggers do not see
it, and it is the cheapest way to erase everything at once.

The remainder noted here — the API being the table owner, and therefore able to
`ALTER TABLE ... DISABLE TRIGGER` — was closed by the role separation in entry 5.
Runtime connects as `qaflow_app`, which holds `SELECT, INSERT` on `audit_logs`
and nothing else, so the guarantee is now a privilege as well as a trigger. The
integration harness still disables the triggers to clean up between tests, but it
does so as the **owner** and only with `NODE_ENV=test`.

- **What remains:** whoever holds the owner credential can still rewrite history,
  which no in-database mechanism can prevent.
- **Trigger to fix:** shipping entries to an external append-only store, which is
  the only real answer to "who watches the owner".

## 12. Invitation expiry is settled lazily

Overdue invitations move to `expired` when `expireOverdue()` runs, which happens
when somebody invites or lists invitations — not on a schedule.

- **Cost:** a row can sit in `pending` past its expiry date. Acceptance is safe
  regardless, because `findAcceptable` compares `expiresAt` against the clock
  instead of trusting the status, but a listing shown to an admin can be briefly
  stale.
- **Trigger to fix:** a scheduled job, once there is a job runner. Doing it now
  would add a scheduler for one query.

## 13. Single OpenAPI version

The API is versioned by URI (`/api/v1`) but only one version exists, and there
is no deprecation policy yet.

- **Trigger to fix:** the first external consumer that is not our own web
  client.

## 14. Traceability links have no foreign keys

`TraceabilityLink` is polymorphic (`sourceType` + `sourceId`), so PostgreSQL
cannot enforce that either end exists. The service checks that both endpoints are
**alive and in the active organization** before creating a link, deletion purges
the links of the entity in the same transaction (entry 15), and the matrix still
skips a link whose case it cannot find.

- **Cost:** a direct database write, or a future code path that forgets the
  check, can leave a link pointing at nothing. Nothing crashes, but the matrix
  quietly under-reports.
- **Trigger to fix:** a periodic integrity job, or a trigger per entity type,
  once link volume makes a silent gap expensive. Deliberate: the alternative is
  six join tables and a migration per new relation type.

## 15. Deleted entities keep their links — resolved

Soft-deleting a requirement, case, run or defect now deletes its links **inside
the same transaction** as the soft delete, in both directions, scoped to the
organization. Deleting a suite purges the links of the cases it takes with it,
and deleting a run purges the links of its results, which are unreachable once
their run is gone. The link row is removed rather than flagged: removing a link
by hand has always been a real `DELETE`, and `AuditLog` keeps the history,
including how many links went (`removedTraceabilityLinks`).

Archiving is deliberately different. An archived case **keeps** its link and
stays visible in the matrix flagged as archived, but it does not count towards
coverage or verification: a requirement whose only test is deprecated is not
tested today. Restoring the case brings the coverage back with no new link.

- **What remains:** links are still not constrained by the database, so a direct
  SQL write can create an orphan (entry 14).

## 16. Dashboard aggregates are computed on every request

Eight `count`/`groupBy` queries per call, all indexed, none loading rows. Fine at
current scale; not fine for an organization with hundreds of thousands of
results refreshing a dashboard every minute.

- **Trigger to fix:** measured p95 above ~300 ms. Then materialize per project
  and invalidate on write, which needs a job runner.
- **After S2-F9:** the analytics endpoints follow the same rule (grouped SQL,
  no rows) but run more statements per call — trends add five bucketed
  aggregates — and still nothing is cached or materialized. The MVP endpoint's
  coverage count no longer loads requirement ids.

## 17. Coverage counts links, not intent

A requirement is "covered" if any link to a **live, non-archived** case exists.
Nothing checks that the case is meaningful or of the right depth.

- **Cost:** coverage can be gamed by linking one trivial case to everything.
  `verified` (executed, passed, no open defect) is the honest metric and is
  reported alongside it.
- **Trigger to fix:** risk-weighted coverage, when customers start reporting on
  it externally.

## 18. Integration adapters are contracts with noop providers

No provider talks to the network. Writes reject with
`IntegrationNotConfiguredError` and reads return empty, deliberately rather than
returning plausible fake data.

- **Cost:** `IntegrationConnection` rows can be created but do nothing;
  `secretRef` is stored and never resolved.
- **Trigger to fix:** the first paying customer that needs Jira. The work is one
  adapter plus a provider token swap in `IntegrationsModule`, not a migration.

## 19. The audit log has no retention policy

`audit_logs` grows without bound and is only exposed to owners and admins,
paginated, with no export.

- **Trigger to fix:** partitioning by month plus a retention window, before the
  table makes vacuum painful or a customer asks for a compliance export.

## 20. Refresh tokens still have a body transport

Browsers receive the refresh token as an `HttpOnly`, `SameSite=Strict` cookie
scoped to `/api/v1/auth`, and the response body carries `refreshToken: null`.
Clients without a cookie jar — the integration suite, CI scripts — opt into the
old behaviour with `X-Refresh-Transport: body`.

- **Cost:** two code paths for one credential, and a script that opts in holds a
  30-day token in memory with no rotation help from the browser.
- **Trigger to fix:** the first machine-to-machine consumer. The right answer for
  it is a scoped API key with its own lifecycle, not a session refresh token;
  once that exists, the header and the body transport can both go.
- **Status (S3-F3):** project API keys exist for result ingestion (ADR 0018);
  the body transport stays until the remaining scripts move to them.

## 21. Project-scoped roles are not enforced — resolved

`ProjectMember` is now read on every project-scoped route: the effective role is
the grant if there is one and the organization role otherwise, and the route's
own `@Roles` list is re-applied to it (`ProjectAccessService`,
`@ProjectScoped`). Endpoints and UI exist to manage grants, and
[`permissions-matrix.md`](permissions-matrix.md) documents the resolution order.

What remains is narrower and listed as its own limitation below, because
conflating the two would make the matrix read as more restrictive than it is.

## 22. A project role does not restrict reading — resolved

**Resolved in S3-F2 (project visibility, ADR 0017):** below `organization_admin`
a member discovers a project only through a row in `project_members`. Owners and
admins keep seeing every project of the organization. A grant with `role: null`
gives access with the member's organization role; removing the grant removes
the project — list, search, counts, dashboards, links, imports, exports and
direct ids — on the very next request. A project the caller cannot see answers
exactly like an id that never existed (same status, same code, same message),
so neither errors nor counts enumerate it. No migration was needed.

The original description is kept for context:

Grants changed what somebody may **do** in a project, never what they could
**see**: every member of an organization could read every project in it. S2-F8,
S2-F9 and the PR #1 security round narrowed the content (every `projectId` list
authorized with `*.read`, analytics aggregated only allowed projects), but the
project list still showed every project name of the organization.

What is left is tracked in entry 39.

## 23. The roles guard fails open on project-scoped routes — resolved

**Resolved in the PR #1 security round:** `ProjectScopeContractInterceptor`
(global) fails a `@ProjectScoped` handler with 403 when it completes without a
project access decision (`ProjectAccessService.assertRouteAccess`,
`authorizeProjectScope` or `projectsAllowing`). The convention below is now a
runtime check; the original description is kept for context.

On a route marked `@ProjectScoped`, a caller whose organization role is
insufficient still passes the guard when _any_ grant they hold would allow the
action; the service then decides against the actual project. The alternative was
worse — with a strict guard a grant could only ever take power away — but it
means the guard is no longer the last line of defence on those routes.

- **Cost:** a project-scoped route that forgets to call `assertRouteAccess()`
  would let a grant holder act in a project where they hold nothing. Every route
  is covered today, and the integration suite asserts the asymmetry, but this is
  a convention rather than something the compiler enforces.
- **Trigger to fix:** an interceptor that fails the response when a
  project-scoped handler completed without resolving a project — cheap to add
  once, and it turns the convention into a check.
- **After S2-F8:** the shape is the same with permissions: the guard also passes
  when any project override _grants_ the required permission somewhere, and a
  _revoke_ is only applied by `assertRouteAccess`. The convention now carries
  more weight, which makes the interceptor more urgent, not less.

## 24. Three advisories with no upgrade path we can take

`npm audit` reports 5 high-severity findings, in three groups. None is fixable by
changing a version we control, so each is recorded with its reachability instead
of being "fixed" by a forced resolution:

**`@fastify/static` ≤ 10.1.1** (four advisories: path traversal in directory
listing, route-guard bypass via encoded separators and via traversal,
authorization bypass on non-canonical paths). The fixed line is 10.1.2+, and the
workspace does depend on a fixed version — but the copy that actually serves
requests is the one npm installs for the **optional peer** of
`@nestjs/platform-fastify`, whose range is `^8.0.0 || ^9.0.0`. Forcing 10.x with
an `overrides` entry leaves the tree in a state npm itself reports as invalid, so
it was reverted.

- **Reachability:** the only handler that serves static files is the Swagger UI
  mounted at `/docs`. The app never calls `useStaticAssets()`, so no application
  route is served from disk, and the assets exposed are Swagger's own.
- **Mitigation shipped:** `/docs` is now off by default in production, so the
  handler does not exist in a production deployment unless it is switched on
  deliberately (`SWAGGER_ENABLED=true`).
- **Trigger to fix:** `@nestjs/platform-fastify` widening its peer range to
  `^10`. Then a single hoisted copy is enough and the override becomes
  unnecessary.

**`deepmerge-ts` < 8 through `@prisma/config`** (stack exhaustion on recursive
object graphs). Reached only by the Prisma CLI while merging its own
configuration, from a file in this repository, at migration time — not from a
request, and not from customer input. The latest `@prisma/config` still pins
`deepmerge-ts@7.1.5`, so there is no version to move to.

**`nanoid` < 3.3.18 through `postcss` and Vite.** Build-time only, in the
frontend toolchain; it never ships in a bundle and never sees a request.

- **Cost of all three:** `npm audit` is not clean, so it cannot be a CI gate
  without a suppression file, and a suppression file is where real findings go to
  hide.
- **Trigger to revisit:** each upstream release. The check to run is
  `npm audit --omit=dev`, and the question to answer is always reachability, not
  the severity badge.

## 25. Intermittent logout on full page loads

> **PR #1 security round:** a confirmed cause of spurious logouts was fixed —
> two concurrent refreshes of the same token both rotated it, and the loser's
> reuse detection revoked the winner's family. `SessionsRepository.rotate()`
> now consumes the predecessor conditionally (`revokedAt IS NULL`); the loser
> gets a plain 401 and the winner's session survives. A later replay of the
> consumed token still revokes the family.
>
> **S2-F9 close review:** the remaining cross-tab half of the hypothesis is
> closed on the client — `refreshSession()` rotates under a Web Lock
> (`navigator.locks`, name `qa-flow-hub:refresh`), so two tabs or a full page
> load no longer present the same cookie at once. Server semantics are
> unchanged: no reuse grace window was added.

During the manual end-to-end session the client logged itself out twice while
navigating by typing a URL in the address bar with a valid session, and once on
`Ctrl+Shift+R`. Plain `F5` reloads never did it, and no sequence reproduced it on
demand. **No change was made to authentication**: a speculative fix to a login
system, validated by a bug that does not reproduce, is how a security control
becomes folklore.

- **Symptoms:** the app returns to the login screen mid-session; the next login
  succeeds normally, which rules out a corrupted account or a clock problem.
- **Standing hypothesis — refresh rotation, not expiry.** Refresh tokens rotate
  on every use, and presenting an already-rotated token is treated as theft:
  `AuthService.refresh` revokes the **whole family**
  (`revokeFamily(..., 'reuse_detected')`). Two concurrent `/refresh` calls with
  the same cookie therefore end the session rather than one of them losing a
  race. The client's guard against that (`ensureRefresh`, a module-level promise
  in `apps/web/src/api/http-client.ts`) only serialises calls **within one
  JavaScript context**, and a full page load creates a new one — which matches
  the observation that address-bar navigation and a hard reload failed while
  `F5` did not.
- **Cost:** rare, self-correcting, but indistinguishable to a user from the
  product forgetting who they are — and if the hypothesis is right, one stray
  concurrent refresh logs the user out of **every** device on that family.
- **How to instrument before touching auth:** log `familyId`, `sessionId` and
  the request id on every `/refresh`, and count how often two arrive for the
  same family within a second; the reuse-detection branch already logs, so the
  question is only whether that log line appears at the moment of a logout. If
  it does, the fix is a short reuse grace window for the immediately previous
  token of a family (the standard remedy) — a deliberate, tested weakening of
  rotation, not a guess.
- **Trigger to fix:** the log line above appearing in a real logout, or one
  reproducible sequence.

## 26. Destructive and restorative actions that only exist in the API

The API exposes more of the entity lifecycle than the client does. This was
invisible until the manual pass, because every one of these routes is covered by
integration tests and none of them had a button.

| Action               | API | UI                              |
| -------------------- | --- | ------------------------------- |
| Archive a test case  | yes | yes                             |
| Restore a test case  | yes | **yes, added in this delivery** |
| Delete a requirement | yes | no                              |
| Delete a test case   | yes | no                              |
| Delete a test run    | yes | no                              |
| Delete a defect      | yes | no                              |

Restoring a case was added because it is the counterpart of a button that
already exists, uses the same permission, and without it archiving is a one-way
door in the interface. The deletions were **not** added on the same reasoning:
they are soft deletes, but they purge traceability links in the same transaction
(entry 15), so the undo is not symmetrical and the screen needs a confirmation
step that says what else disappears. That is a product decision, and scope was
not widened to make it unilaterally.

- **Cost:** an organisation owner cannot correct a mistyped requirement or a
  duplicated run without calling the API.
- **Proposal when it is taken up:** one shared confirmation dialog that names
  the entity and the number of links that will be purged, wired to the existing
  `DELETE` routes; visible only to the roles the API already requires. It is a
  small change once the wording of the warning is agreed.
- **Trigger to fix:** the first pilot user who needs to undo something.

## 27. Integration settings without a credential store (S2-F1)

S2-F1 shipped `Settings → Integrations` on the approved premise that **no
credential is stored in this phase**. `IntegrationConnection.secretRef` exists
and is never written: the API accepts no token, rejects secret-like keys in
`settings`/`accountMetadata`, and returns only `hasCredential` (always `false`
today). The encrypted store, its key management and the token intake are
S2-F4's deliverable, and building a provisional version here would have fixed
the credential format before the only real consumer exists.

Consequences that follow from the same decision and are deliberate:

- **Connect** cannot connect anything. It persists the configuration, flips
  `enabled` and leaves the status `pending`; **Test connection** records
  `lastConnectionTestAt` and answers with the phase that delivers the provider
  instead of calling an adapter. No connection can reach `connected` until S2-F2,
  S2-F3 or S2-F4 land, and the UI says so on every card.
- The screen edits `settings` and `accountMetadata` as free `key=value` lines
  because the keys each provider needs are decided by the phase that implements
  it. A schema-driven form per provider replaces it once those phases exist.
- Uniqueness moved from `(organizationId, provider, displayName)` to
  `(organizationId, provider)`: one connection per provider and organization.
  Several Jira sites for one tenant is not a use case the roadmap has, and
  relaxing a unique index later is cheaper than de-duplicating rows.
- Availability per provider (which modes exist, which phase implements it)
  lives in a static table in the API, not in the database. It changes with a
  release, never with a customer action, so a table would be configuration
  disguised as data.

- **Cost:** the settings screen is complete but inert until the next phases;
  an owner can prepare the configuration and nothing else.
- **Trigger to fix:** S2-F2 (Jira mock flips `connectable` for `mock`), S2-F4
  (credential store, `hasCredential` becomes meaningful).

## 28. The Jira mock lives in memory (S2-F2)

`JiraMockStore` keeps its projects, users and issues in process memory, one
tenant at a time, and re-seeds itself on every start. That was the point: a
deterministic provider that tests can reason about (`10103`/`QA-3` is always the
first created issue) without a provider-specific table, migration or RLS policy
that S2-F3 would have to repeat for TestRail.

The `ExternalReference` rows it produces are real and persistent, so the two
sides drift on restart: a reference can point at an id the mock no longer has,
or — worse — at an id the mock has handed to somebody else's issue since. The
sync handles the first case (it recreates the issue and moves the reference,
recording `previousExternalId`); the second is indistinguishable from a
legitimate update and is not detected. A second API instance would have its own
mock as well.

- **Cost:** in development, "Re-sync" after an API restart silently updates the
  wrong mock issue when ids were reused; never a data-loss risk for internal
  entities, only for the mock's own state.
- **Trigger to fix:** a real Jira (ids are never reused there), or a request to
  keep mock state across restarts — then persist the store in a `jira_mock_*`
  schema behind the same `JiraMockStore` interface, with tenant isolation as a
  column, and drop the reset-on-start behaviour.

Also deliberate and cheaper to change later than to design now:

- Sync is one-directional and on demand (a button, no polling, no webhook): a
  change made in Jira is not pulled back. S2-F5 owns bidirectional traceability.
- The web hides no Jira action by role; the API refuses and the cell shows the
  message. The same convention the rest of the client follows until S2-F8.

## 29. The TestRail mock shares the Jira mock's shape — and its limits (S2-F3)

`TestRailMockStore` is the same idea as entry 28 with TestRail vocabulary: in
memory, one tenant map per organization, re-seeded on start, deterministic ids
(`2`/`3`/`2`/`2` for the first suite/case/run/result a test creates). Everything
in entry 28 about references outliving the mock across restarts applies here
verbatim, with one aggravation: TestRail results are append-only, so a result
reference whose id the mock has re-issued to another test cannot be detected as
stale — `fetchResult` finds _a_ result and the sync reports `unchanged`.

Decisions taken in this phase that are cheaper to revisit later than to design
now:

- **Runs spanning several suites.** TestRail ties a run to one suite. A
  qa-flow-hub run that mixes cases from two suites is pushed against the suite
  with the most cases; the others are dropped from the external run and listed
  in `metadata.skippedCases`. The honest alternative (a TestRail _plan_ with one
  run per suite) is a second object type and a second reference; nobody has
  asked for it yet.
- **Sections carry no reference.** They are matched by name inside the suite on
  every sync. Renaming a section internally therefore creates a new one in
  TestRail rather than renaming the old; the case moves, the empty section
  stays. A `test_section` `LinkableEntity` fixes it when it matters.
- **Only the latest result is offered for sync in the UI.** Older attempts can
  still be pushed through the API, out of order on the TestRail side. The screen
  keeps the tester on the happy path; the API keeps the door open.
- **No import (TestRail → qa-flow-hub).** `importCases` exists on the port and
  the mock answers it, but no service consumes it: the phase was approved as
  push-only. Import needs a dry run and a per-row report, and its result — a
  case owned elsewhere — is a traceability question S2-F5 has to answer first.
- **`TestManagementAdapter` grew to twenty methods.** It is one interface
  because the provider is one product; if a second test-management provider
  ever arrives, split it by entity (`SuiteSync`, `CaseSync`, …) before
  implementing it twice.

- **Cost:** development-only drift after restarts, as in 28; a multi-suite run
  looks complete in TestRail while it is not (the metadata says so, the UI does
  not yet).
- **Trigger to fix:** a real TestRail, or S2-F5 needing the import direction.

## 30. The GitHub mock imports results by tag, in memory (S2-F4)

`GitHubMockStore` is the third in-memory, per-organization, re-seeded-on-start
mock (entries 28 and 29 apply). Its ids are fixed rather than allocated (the
store is read-only for the product: nothing is created in GitHub), so the drift
described there is narrower — a reference can only go stale if the seed
changes — but the shape is the same and a real adapter will have to cope with
runs GitHub has purged (90 days of retention) exactly as `linkRun` does today
when `fetchWorkflowRun` returns `null`.

Decisions taken in this phase that are cheaper to revisit later than to design
now:

- **Matching is by `@C-n` tag against `<PROJECT>-C-n`.** The automated test
  says which case it covers by carrying the case number in its title, the
  Playwright convention for tags. It is fragile on purpose: a renumbered case, a
  case copied between projects or a tag typo silently becomes `case_not_in_run`
  or `no_case_tag`. The report makes it visible; nothing makes it impossible.
  The honest alternative — a `TestCase ↔ Automated Test` reference the tester
  confirms once — is the S2-F5 traceability line and must not be improvised in
  a mock phase.
- **A run links to one workflow run.** Linking a second one moves the reference
  (`previousExternalId`) instead of adding a row, so a nightly run that gathers
  several CI runs (retries, shards, matrix jobs) can only point at the last.
  Results already imported from the previous run stay: they are append-only and
  keyed by result id, so they are neither duplicated nor removed.
- **An imported `TestResult` looks like a manual one.** `executedById` is the
  member who pressed Import, not a bot; the comment carries the origin
  (`Automated (playwright / chromium) — acme/web-checkout#41 · …`) and the
  `ExternalReference` carries the metadata. Telling automated from manual
  results therefore means joining references. A provider-neutral `source`
  column on `TestResult` would be cleaner, but it is a migration on a business
  table decided for one provider; it waits for S2-F5 or S2-F9, whichever needs
  to filter automated results first.
- **No push in the other direction.** GitHub is read-only from the product's
  point of view: the mock exposes no create/update and the port has none. A
  real provider that annotates a check run or comments on a PR is a different
  port (`AutomationReporter`), not an extension of this one.
- **Jobs, artifacts and branches are browse-only.** They are listed through
  the API and covered by tests, but no screen shows them and no reference is
  created for them. They exist so the port is complete for the real adapter.
- **`settings.simulateFailure` is a real setting.** As with Jira and TestRail,
  an operator could set it on a mock connection in production. No real adapter
  will read it, and it disappears with the mocks.

- **Cost:** development-only drift after restarts, as in 28; a mistagged
  automated test is reported, never imported, and someone must read the report.
- **Trigger to fix:** GitHub Real (post-S2), or S2-F5 deciding how an
  automated test is bound to a case.

## 31. External traceability is derived, not verified (S2-F5)

The consolidated view computes each row's status from what the database
already knows — the reference, the entity's `updatedAt` and `archivedAt` /
`deletedAt`, the connection state — and only talks to the provider when
someone presses **Verify**. That is deliberate: a `GET` that calls three
providers per row would be slow, would fail with the provider and would need a
cache (entry 3) to be usable. But it means the table can be confidently wrong
until verified.

Decisions to revisit later rather than design now:

- **`stale` is "the internal side changed after the last sync".** The provider
  side changing is invisible until Verify runs, and even then the mock only
  says _present_ or _lost_: it does not compare fields. A real adapter would
  need a change marker (`updated` on Jira, `updated_on` on TestRail, the run's
  `updated_at`) and the row would need to store the one it last saw.
- **`projectId` on `ExternalReference` is denormalised.** It is copied from the
  entity at write time so a project can list its references — including the
  ones whose entity has been deleted — without six joins. Nothing moves
  entities between projects today, so nothing can desynchronise it; the day
  that exists, the move must update the references in the same transaction.
- **Missing rows are generated, not stored.** An entity a configured provider
  is expected to track and has not seen yet appears as `missing` with
  `referenceId: null`. The expectation table (Jira → requirements and defects,
  TestRail → suites, cases, runs; GitHub → runs) lives in the service, not in
  configuration: an organization that uses Jira for defects only will see
  every requirement as `missing` with no way to say "not expected".
- **Verify writes into `metadata`.** `verifiedAt` and `providerState` are
  stored on the reference so the audit trail stays on the row, next to
  `previousExternalId`. It is the third thing metadata carries (provider
  fields, re-link history, verification); when a fourth arrives, a
  `verifiedAt` column and a `history` table are the honest shape.
- **Duplicates are reported, never repaired.** Two references for the same
  entity and provider, or one external id shared by two entities, are `error`
  rows with `duplicate_reference` / `shared_external_id`. The current sync
  services cannot produce them (one row per entity is enforced there), so they
  can only come from a real importer or a manual fix; the view makes them
  visible and leaves the decision to a person.
- **`TestCase ↔ Automated Test` is still the tag.** The approved line exists
  in the view as the imported result's row (`externalKind: automated_test`),
  but the binding is still `@C-n` matching (entry 30). A confirmed, stored
  binding was left out to keep this phase from redesigning the GitHub import.
- **Re-sync in the web reuses the provider endpoints.** There is no
  `POST /traceability/resync`; the page calls Jira/TestRail sync or GitHub
  re-link with the row's entity. A generic endpoint would add a fourth place
  that knows which provider handles which entity.

- **Cost:** a row can read `synced` while the provider has silently changed or
  deleted the object; someone must press Verify, and on a large project Verify
  is O(references) provider calls with no batching.
- **Trigger to fix:** the first real adapter (change markers and batching), or
  S2-F9 wanting to count stale references without a manual Verify.

## 32. Email is mock-only, delivered in the request, with no retry (S2-F6)

> **S3-F5 update:** retries, backoff, crash recovery of `pending` rows and a
> manual retry now exist (ADR 0020, debt 42). The provider is still mock-only;
> the rest of this entry stands.

S2-F6 built the whole notification path — typed domain events, recipients,
preferences, templates, a persistent `Notification` ledger and the
`EmailAdapter` port — but the only provider is `MockEmailAdapter` and
`EMAIL_PROVIDER` accepts nothing else. Nobody receives mail.

- **Synchronous, in-process delivery.** The listener renders, inserts the
  `pending` row and calls the adapter inside the request that raised the
  event. A listener failure is logged and swallowed, so the business write
  never fails because of mail — but a `failed` row stays `failed`: there is no
  retry, no backoff and nothing that drains `pending` rows left behind by a
  crash between insert and send. The ledger already has the columns an outbox
  worker needs (`status`, `attempts`, `attemptedAt`, `dedupeKey`); the worker
  and its scheduler are debt 3 and were deliberately not started here.
- **Debt 4 is downgraded, not closed.** Invitations still hand the token back
  in the API response (entry 10) because with a mock provider that is the only
  way the invitee gets the link. Entry 12 (lazy expiry) is untouched.
- **No password reset.** The product has no reset flow, so the security mail
  is "password changed"; a reset mail needs the reset endpoint first.
- **Preferences are global per user**, not per organization. A tester in two
  organizations cannot silence one of them.
- **Mock capture is in memory** (last 500 messages, lost on restart), like the
  Jira/TestRail/GitHub mocks (entries 28–30). The ledger persists; the bodies
  do not, by design.
- **Deduplication is a unique `dedupeKey` per event fingerprint**, so the same
  assignment is not mailed twice, but a rapid assign → unassign → assign of the
  same cases is one email, and two different partial assignments are two.

What activating real email requires, in order:

1. a credential source (the same store S2-F10 needs for GitHub real): the
   provider key must never be in `IntegrationConnection.settings` or in Git;
2. one class implementing `EmailAdapter` for the chosen vendor (SMTP, SES,
   Resend, SendGrid, Mailgun — the port is the same for all; no decision has
   been taken), registered under `EMAIL_ADAPTER` in `IntegrationsModule` and
   the `EMAIL_PROVIDER` enum widened;
3. a public base URL for the links the templates render (`acceptUrl`,
   `runUrl`, `defectUrl`) and a verified sender for `EMAIL_FROM`;
4. the outbox worker: drain `pending`/`failed` rows with bounded retries and
   move sending out of the request path;
5. then remove `token`/`acceptUrl` from `CreatedInvitationView` (closes 10),
   and consider bounce/complaint webhooks to flip `sent` → `failed` after the
   fact.

- **Cost:** mail is a developer-facing feature only; a transient provider
  error will be visible in the ledger but never recovered automatically.
- **Trigger to fix:** the first external user who must be invited by mail, or
  S2-F10.

## 33. Evidence lives on local disk behind the API (S2-F7)

S2-F7 made evidence real, but the only production-shaped provider is
`LocalStorageProvider`: bytes sit under `STORAGE_LOCAL_ROOT` on the API host.

- **Single host, no durability story.** The directory is not replicated and is
  not part of any backup; two API instances would see two different stores.
  A container restart keeps the files only if `./var/storage` is a mounted
  volume. _S2-F10:_ compose mounts `api-storage`, readiness probes writes,
  and `docs/deployment.md` covers backing it up with the database; replication
  and multi-instance sharing remain open.
- **Downloads stream through the API.** There are no pre-signed or
  time-limited URLs: every byte of every screenshot passes through Node and
  through the session token. Safe, but it makes the API the bandwidth
  bottleneck and means a preview can never be a plain `<img src>`.
- **No quotas or retention.** `UPLOAD_MAX_SIZE_BYTES` limits one file; nothing
  limits an organization, a project or total disk. Soft-deleted rows point at
  already-deleted objects, and nothing sweeps objects whose row was never
  written (a crash between `put` and `create`) or rows whose object vanished.
- **Content validation is a magic-byte check**, not a scan. A PNG with a valid
  header and a malicious payload is accepted; PDFs can carry JavaScript. The
  `nosniff` + `attachment`-for-text headers stop the browser executing what we
  serve, not the tester's machine from opening what they download.
- **The migration emptied `attachment_metadata`.** Correct for this codebase
  (the MVP never wrote a row) but a deployment that had used the scaffold
  table would have lost its metadata; there is no backfill path.
- ~~**`MemoryStorageProvider` is selectable at runtime**~~ — closed in S2-F10:
  `STORAGE_PROVIDER=memory` is refused when `NODE_ENV=production`.

What moving to S3-compatible storage requires — and what it does **not**:

1. one class implementing `StorageProvider` (`put`/`get`/`head`/`delete`)
   over the S3 API (AWS, R2, MinIO — same wire protocol, no vendor decision
   taken), registered in `StorageModule` under a new `STORAGE_PROVIDER` value;
   `AttachmentsService`, the controller, the repository and the web client do
   not change: they see keys and streams only;
2. credentials through the `SecretResolver` port (ADR 0014) — never in
   `.env` committed to Git, never in `IntegrationConnection.settings`;
3. optionally a `presignGet(key, ttl)` method on the port for time-limited
   download URLs, with `LocalStorageProvider` returning `null` so the API
   keeps streaming where the provider cannot sign;
4. a migration script that copies existing local objects to the bucket and
   flips `storageProvider` on each row (the column exists for this);
5. a sweeper job (debt 3's runner) that reconciles rows and objects and
   applies retention;
6. per-organization quotas if evidence becomes a billable dimension (S2-F11).

- **Cost:** fine for development and a single-host pilot; not acceptable for a
  multi-instance deployment or for evidence that must survive the host.
- **Trigger to fix:** the first deployment with more than one API replica, or
  the first customer whose evidence must be retained under an SLA.

## 34. Project permission overrides: what S2-F8 leaves (S2-F8)

- **No organization-level overrides** — by decision. The organization is
  governed by roles; an override exists only per (project, user). This is a
  future extension, not a blocker: the table would gain a nullable `projectId`
  and the resolver one more layer.
- **Permissions are strings in the database.** `permission` is `text`
  validated by Zod on write and filtered with `isPermission` on read, so a
  renamed or removed permission leaves inert rows instead of failing a
  migration. There is no clean-up job for them.
- **Overrides do not follow the role.** Changing somebody's project role keeps
  their overrides; a grant that became redundant stays visible as an override.
  Removing a member from the organization cascades nothing yet — the rows stay
  until the project or user is deleted (inert, because the membership guard
  runs first).
- **Effective permissions cost two reads per request and project** (grants and
  overrides), memoized per request only. Fine at this size; a cache keyed on a
  membership version would be the next step if it shows up in traces.
- **`@Roles` and `@RequirePermission` coexist.** Organization routes still use
  roles; a route carrying both is satisfied by either. Migrating the remaining
  `@Roles` routes is mechanical but changes their semantics for nobody today,
  so it was left out.
- **No denial audit.** A 403 caused by a revoke is not recorded (same as
  before; see the permissions matrix).

- **Cost:** low today; the string column and the role/override drift are the
  two things a support engineer will meet first.
- **Trigger to fix:** custom roles (S2-F11 plans) or the first request for an
  organization-wide exception.

## 35. Analytics are computed live, in UTC, from internal data only (S2-F9)

- **Computed on every request.** No cache, no materialized views, no new
  indexes: the existing `organizationId`/`projectId`/status indexes serve the
  grouped statements, and nothing was measured yet that justifies more. A
  dashboard load issues ~6 project requests in parallel, each one transaction.
- **UTC buckets only.** A team in UTC−8 sees a day bucket that starts at 16:00
  local time. A `tz` parameter needs `date_trunc(..., AT TIME ZONE)` and a
  validated IANA zone.
- **Run scope is "alive in the window"**, not "executed in the window": the
  current distribution uses each case's latest status even if that result
  predates `from`. Trends, by contrast, count results by `executedAt`. Both are
  documented; a customer may still expect one definition everywhere.
- **Coverage is link coverage** (entry 17): the history counts a requirement
  from the bucket of its first link and does not see links that were later
  removed (deleted links are gone). A `verified` series is not in analytics yet.
- **Activity covers results, defects and runs** — not requirements, cases or
  traceability changes — and is capped at 15 items without paging.
- **Charts are hand-rolled SVG** with a data table each; no tooltips, zoom or
  export (CSV/PDF). Adding a chart library is a product decision, not needed
  for accessibility.
- **No external sources.** Jira, TestRail, GitHub Actions and Playwright are not
  aggregated; the contracts keep sources out of the response shape so a feed
  can add a series without breaking the page.
- **The MVP `GET /dashboard` stays**, unused by the web, for compatibility. It
  should be removed or redirected once nothing calls it.

- **Cost:** low at current scale; time zone and run-scope semantics are the
  first questions a customer report will raise.
- **Trigger to fix:** measured p95 over ~300 ms (materialize, with the job
  runner of entry 3), the first non-UTC customer, or the first external source.

## 36. Production readiness: what S2-F10 leaves (S2-F10)

S2-F10 made an instance safe to deploy and operate; it did not deploy one.

- **Rate limits are per instance** (entry 1, by decision). The edge limit is
  documented, not provisioned: nothing in this repository configures a CDN
  or a WAF.
- **`SecretResolver` has no consumer and one provider.** `EnvSecretResolver`
  cannot hold per-tenant credentials created at runtime; the external manager,
  its client, caching and rotation arrive with GitHub Real (ADR 0014).
- **Metrics are in-process and minimal.** Counters reset on restart (Prometheus
  handles that), there are no database pool, event-loop lag or business
  metrics, no alert rules and no dashboards. A metrics library
  (`prom-client`) becomes worth it with the first such metric.
- **No tracing.** Correlation is the request id across header, logs, errors
  and audit; there is no OpenTelemetry span propagation to the database or
  to integrations.
- **Error tracking is the log.** Unexpected exceptions are JSON lines with a
  stack; nothing groups or alerts on them.
- **Readiness re-checks on every probe**: one `SELECT 1`, one read of
  `_prisma_migrations`, one write+delete in storage. Concurrent probes share
  the running check (single flight), so a burst costs one check; sequential
  probes are not cached, so an orchestrator probing every second pays one
  check per second per instance.
- **The rate-limit store is ours** (`SnapshotRateLimitStore`), because the
  plugin's default store rejected a whole concurrent burst. It is a fixed
  window capped at 5,000 tracked keys; a plugin upgrade should re-run the
  concurrent-burst regression before switching back.
- **The role check runs at boot**, not continuously: a grant changed while the
  instance runs is seen only at the next start (readiness reports the boot
  result).
- **Migration safety is pattern matching** on the SQL text, not a parser, and
  only for migrations after `REVIEWED_HISTORY`. It catches the common
  destructive statements; it cannot tell whether a backfill is batched or an
  index is built concurrently on a large table.
- **Backups are scripts, not a schedule.** `db-backup.sh` and
  `restore-drill.sh` exist and were exercised against the development
  database; cron/CI scheduling, off-host encrypted copies and PITR depend on
  the hosting choice. RPO/RTO targets are targets until a drill runs on
  production-sized data.
- **CSP allows `'unsafe-inline'` styles** in the web client (React inline
  `style` attributes and SVG charts); scripts are `'self'` only.
- **`/docs` in production uses helmet's default CSP**, which is what Swagger UI
  needs; leaving `SWAGGER_ENABLED` off in production remains the rule.

- **Cost:** the platform can be deployed and operated by someone who reads
  `docs/deployment.md`; incidents are still noticed by logs and probes, not
  by alerts.
- **Trigger to fix:** the first production deployment (alerts, scheduled
  backups, edge limit), GitHub Real (secret manager), or a measured need for
  tracing.

## 37. Billing runs on a mock provider (S2-F11)

S2-F11 built the whole subscription lifecycle against a deterministic mock
behind the `BillingProvider` port (ADR 0015). What it leaves:

- **No real provider.** Production refuses to boot with `BILLING_PROVIDER=mock`
  by decision, so billing cannot ship to production until Stripe (or the
  chosen alternative) is implemented. The mock keeps its state in memory: an
  API restart forgets its customers, while our tables keep theirs.
- **Catalog prices are display values.** With a real provider they must be
  checked against the provider's price objects at startup.
- **No tax, proration, coupons, seats or usage-based pricing.** The mock bills
  an upgrade as the full monthly price difference, without proration; real
  proration is the provider's job.
- **Storage usage is the sum of live attachment metadata**, recomputed on
  every guarded upload; there is no materialized counter.
- **Limits are checked under an advisory lock per organization and
  resource**, which serializes the guarded writes of one organization on that
  resource (project creation; invitations and acceptances; uploads). Fine at
  today's volumes; a counter table becomes worth it if uploads contend.
- **Webhook events are kept forever.** `billing_webhook_events` needs a
  retention job once volume matters; deduplication only needs a window longer
  than the provider's retry period.
- **Event ordering is by provider timestamp only.** Subscription and invoice
  rows remember the newest event applied (`lastEventAt`) and ignore older
  ones, under a per-organization billing-state lock; two events with the
  _same_ timestamp are applied in arrival order. Stripe timestamps have
  one-second resolution, so its adapter should re-fetch the object instead of
  trusting a tie.
- **The mock's in-process delivery is not retried.** If applying one queued
  webhook fails, the rest of that batch is dropped (a real provider retries;
  the mock forgets). The webhook itself is atomic: a failure or a restart
  halfway leaves neither the event row nor its effects.
- **The organization list shows the cached plan.** `GET /organizations/current`
  and `/billing` refresh it from the subscription and the clock; the list of
  the caller's organizations may show a trial plan that already expired until
  one of those runs.
- **Dunning is passive.** `past_due` keeps the paid plan for the grace period
  and then falls back to Free; nobody is emailed.
- **The members limit counts active members plus pending, unexpired
  invitations**, so a pile of unanswered invitations can block a new one until
  they are revoked or expire. Archived projects keep their slot (archiving is
  reversible); only deleted projects free it.
- **E2E cannot start the API with `NODE_ENV=production`** while the mock is the
  only provider; the production boot rules stay covered by unit and
  integration tests.

- **Cost:** no revenue path in production yet; the product can demonstrate
  and test every billing state.
- **Trigger to fix:** the first paying customer (real provider, tax), or
  measured contention on the advisory lock (counter table).

## 38. Import & export: what S3-F1 leaves (S3-F1)

- **Imports run inside the request.** There is no job runner (debt 3); the
  commit is bounded by `IMPORT_MAX_CASES` and `IMPORT_TX_TIMEOUT_MS` and holds
  a per-project advisory lock while it runs, so two imports into the same
  project queue behind each other.
- **Exports are assembled in memory.** Cases are read with keyset pagination,
  but the CSV body is built as one string before it is sent; `EXPORT_MAX_ROWS`
  (100 000) is what bounds memory. Streaming the reply is the fix when a
  customer needs larger exports.
- **Duplicates are detected by suite, section and normalized title.** The
  TestRail `ID` is used while parsing but not stored as an external reference,
  so renaming a case in TestRail and re-importing creates a new one.
- **Section depth is limited to 5**, not the 10 mentioned in the plan; a
  deeper TestRail hierarchy is reported row by row (`SECTION_DEPTH`) and has to
  be flattened before importing.
- **Linking from `references` needs `traceability.manage`**; a qa_lead whose
  override revokes it gets `REFERENCE_NOT_ALLOWED` for those rows.
- **`import_jobs` are kept forever.** The runtime role cannot delete them and
  expired jobs keep their summary and issues (the plan is cleared). A
  retention job belongs with the audit-retention work (debt 19).
- **The import rate limit is per client IP and per instance**, like every
  other limit (debt 1).
- **Printing is not audited**: the browser prints what an authenticated page
  already shows. CSV exports are audited with their row count.
- **Manual case creation is still allowed in archived projects.** The import
  refuses them; the existing manual endpoint was left untouched in this phase.
- **Section and suite names match exactly (case-sensitive).** A file with
  `login` next to an existing `Login` section creates a sibling, so its cases
  are not detected as duplicates of the ones under `Login`. Titles are compared
  case-insensitively and in Unicode NFC. Kept on purpose for now (user
  decision in the S3-F1 review); changing it needs a rule for existing
  siblings that differ only in case.
- **Section path escaping is a qa-flow-hub CSV convention.** `\>` and `\\` are
  decoded only in the `qaflow_csv` format; TestRail does not escape its
  `Section Hierarchy`, so a TestRail section whose name contains `>` still
  arrives as one more level. A hand-written backslash before any other
  character is kept as typed.
- **Two jobs that plan the same new suite or section cannot both commit.** The
  second one is `IMPORT_STALE` by design (its plan said "create") and needs a
  new dry run, which then reuses what the first created.
- **CSV and TestRail CSV only.** XML and XLSX exports from TestRail, and
  custom fields, are reported as warnings and ignored.

- **Cost:** large migrations need splitting into files of 5 000 cases; no
  server-made PDF.
- **Trigger to fix:** the first customer import above the limits, a request
  for scheduled reports, or the job runner landing for another reason.

## 39. Project visibility is enforced in the application, not by RLS

S3-F2 hides projects without a grant in `ProjectAccessService` and the
repositories (`ProjectsRepository.list` with `ids`, `projectsAllowing`,
`authorizeProjectScope`). Row Level Security still has one dimension, the
organization: a query that forgets the visibility check returns projects of the
caller's own tenant, never of another one.

- **Why:** a per-user RLS policy needs the user id as a session setting and a
  `project_members` sub-select on every project-scoped table (requirements,
  cases, steps, runs, results, defects, links, attachments, imports). That is a
  migration over every policy and a join on every read, for a check the
  services already make once per request.
- **Cost:** the second layer that protects against a missing tenant filter does
  not protect against a missing visibility check. Mitigated by
  `ProjectScopeContractInterceptor` (a `@ProjectScoped` route without an access
  decision fails with 403) and by `project-visibility.int-spec.ts`, which
  compares every project read for a hidden project with a made-up id.
- **Trigger to fix:** a customer contract that requires database-enforced
  separation between projects, or a second instance of a missed check.
- **Also:** notifications already delivered keep the project name they were
  sent with after the recipient loses access; owners and admins see the whole
  organization's notification ledger by design.

## 40. API keys and report ingestion: what S3-F3 leaves (S3-F3)

- **One scope.** `results:ingest` is the only scope; reading results or
  creating cases with a key is not possible yet.
- **No rotation helper.** Rotating means creating a second key, switching CI and
  revoking the first; at most `API_KEYS_MAX_ACTIVE_PER_PROJECT` (25) are active.
- **Per-instance rate limit.** `INGEST_RATE_LIMIT_MAX` is counted per key prefix
  in each API instance, like every limit (debt 36).
- **In-request processing.** A report is parsed in memory and recorded in the
  request (5 MiB, 10 000 tests); there is no job runner or async callback.
- **Matching by case key only.** A test without `WEB-C-<n>` in its name, class
  name, tags, annotations or properties is reported as unmatched; there is no
  mapping table and `AutomatedTest` is not populated yet.
- **Results have no human executor.** `executedById` is null; the run and the
  audit entry name the key prefix instead.
- **Reports are kept forever** (summary only, never the file); there is no
  retention job.
- **Visibility.** Keys are bound to one project, so debt 39 does not widen:
  the project check happens in `IngestionService`, under organization RLS.

## 41. Releases: what S3-F4 leaves (S3-F4)

- **No reopen.** `released` and `archived` cannot go back to `in_progress`; a
  hotfix is a new version.
- **Version is immutable.** It is the key CI sends; renaming means a new release.
- **One release per run.** A run that verifies two versions has to be duplicated.
- **Defects are counted through runs only.** A defect without a run is not in
  the release summary; there is no "fixed in release" field.
- **Summary is computed on read** with aggregate SQL; there is no snapshot of a
  release at the moment it was marked released.
- **Release traceability lists every requirement of the project**, not only the
  ones in scope of the release; there is no release scope selection yet.
- **Visibility.** Releases are project-scoped, so debt 39 does not widen.

## 42. Notification outbox: what S3-F5 leaves (S3-F5)

- **At-least-once.** A process that dies after the provider accepted a message
  and before `markSent` sends it again when the lease expires. The row id is
  the idempotency key a real provider would need.
- **In-process interval per replica.** No leader election; replicas coordinate
  through `SKIP LOCKED` only. A replica with `NOTIFICATIONS_WORKER_ENABLED=false`
  still makes first attempts in requests.
- **Rows created before the migration have no payload** and are never retried.
- **No dead-letter view.** An exhausted row is a `failed` row with
  `nextAttemptAt = null`; the ledger filter is the only tool.
- **Payload holds an invitation token while a retry is pending**, in the same
  table the API reads (never returned). Cleared on send or skip.
- **Only email.** Slack and other channels from roadmap item 2.5 need a real
  provider and stay out of scope; `channel` is already in the model.
- **`test_run_failed` is sent once per run completion**; a reopened defect does
  not have its own type (the existing `defect_status_changed` covers it).
- **Metrics.** Outbox counters are logged, not exported to `/metrics`.

## 43. Multi-factor authentication: what S3-F6 leaves (S3-F6)

- **TOTP only.** No WebAuthn/passkeys and no SMS. A second factor type needs a
  `type` column on the factor table; today a user has at most one TOTP factor.
- **No QR code.** The web shows the setup key and an `otpauth://` link; drawing
  a QR needs a dependency that was not approved.
- **Key rotation is destructive.** Secrets are sealed under one
  `MFA_ENCRYPTION_KEY` (format `v1.`); there is no re-encryption job, so
  rotating the key forces everyone to enrol again.
- **No admin reset.** A member who loses both the authenticator and the
  recovery codes needs an operator to delete their `mfa_totp_factors` row; an
  audited support flow is missing.
- **Policy is all-or-nothing per organization.** No grace period, no per-role
  requirement, and members are not notified when the owner turns it on.
- **Challenge cleanup is opportunistic.** Expired challenges are deleted when
  the same user starts a new login; abandoned ones stay until then.
- **Lockout is shared with the password.** Wrong codes increment the same
  counter as wrong passwords, so an attacker who knows the password can lock
  the account out for `AUTH_LOCKOUT_MINUTES` (same trade-off as debt on login).
- **SSO/SAML/SCIM (3.1)** remain out of scope: they need a real identity
  provider.

## 44. Custom fields and workflows: what S3-F7 leaves (S3-F7)

- **Validation is in the service.** The database only checks that
  `customFields` is a JSON object; a raw SQL writer could store an invalid or
  foreign value. A trigger per entity would close it at a performance cost.
- **One filter at a time.** Lists accept a single `customField` /
  `customFieldValue` pair with exact match (containment for multi-select); no
  ranges for numbers or dates, no sorting by a custom field.
- **Not in imports, exports or analytics.** CSV import/export (S3-F1),
  ingestion and dashboards ignore custom fields.
- **Only defects have a configurable workflow.** Requirements, test cases and
  runs keep their fixed statuses.
- **Transition rules are coarse.** A transition can require
  `defects.create` or `defects.manage` and filled fields; no per-role lists,
  no conditions on values, no automatic actions on transition.
- **Required fields apply on write, not retroactively.** Making a field
  required does not flag existing entities that lack it until they are edited.
- **Field order has no UI.** Definitions carry a `position` (new fields go
  last, `PATCH` can change it), but the web has no reordering control.

## 45. Work items: what S4-F1 leaves (S4-F1)

- **Fixed hierarchy.** The rank (epic → feature → story/bug/improvement/spike
  → task) is not configurable; a story cannot contain another story.
- **Free status moves.** Any status can follow any other; there is no
  configurable workflow like the defect one (ADR 0022).
- **No links yet.** Work items are not linked to requirements, test cases,
  defects or commits; traceability and the release dashboard ignore them.
- **No ordering or ranking of the backlog**, no sprints, no bulk edits and no
  notifications on assignment.
- **Not in imports, exports, custom fields or analytics.**
- **Deleted parents need empty children.** Deleting an item with live
  children is refused; there is no cascade or re-parenting helper.
- **`version` is optional.** Clients that omit it still overwrite each other.

## 46. Backlog: what S4-F2 leaves (S4-F2)

- **One order per project.** No separate ranking per release, sprint or
  person; filtered views reorder relative to visible neighbours.
- **Moves are serialised per project** by one advisory lock; very large teams
  reordering constantly would queue.
- **500 items per view.** The backlog is not paginated; longer backlogs are
  truncated (flagged in the response).
- **Bulk edits cover status, priority, assignee, release, estimate and
  labels**, not type or parent, and are capped at 100 items.
- **No live updates.** Other people's moves appear on the next refetch, not
  pushed.
- **Drag and drop is row-level** (native HTML5) with arrow buttons as the
  keyboard alternative; no multi-row drag.

## 47. Hierarchy: what S4-F3 leaves (S4-F3)

- **Rollups are computed on read** from every live item of the project (up to
  2000 per tree); nothing is cached, and bigger projects get a truncated tree.
- **Reparenting is one item at a time**; there is no drag and drop between
  tree levels and no bulk reparent.
- **No keyboard tree navigation** (arrow keys); expand/collapse uses buttons.
- **Progress counts items, not estimates**: a done 1-point task weighs as much
  as an open 13-point story.

## 48. Requirement ↔ work item: what S4-F4 leaves (S4-F4)

- **Only `implements`**: no other semantic between requirements and work
  items, and no direct work item ↔ test case link; the chain to tests goes
  through the requirement.
- **Implementation is computed on read** from the live linked items; the
  implementation filter loads every link of the project once per request.
- **Links of a soft-deleted end are kept, hidden** rather than purged, so a
  restore (not implemented yet) would bring them back.
- **The requirement status is not derived**: `implemented` as a requirement
  status is still set by hand and can disagree with the computed state.

## 49. Sprints: what S4-F5 leaves (S4-F5)

- **No Scrum Board or Kanban** yet (S4-F6, S4-F7): the sprint backlog is a
  table in backlog order, with no per-sprint ordering or swimlanes.
- **Velocity is estimate-based only** and fixed to the last 3 completed
  sprints; no burndown, no per-person capacity, no working-day calendar.
- **Metrics are computed on read** from the live items; completed/committed
  are snapshots, but a later edit of a done item's estimate is not reflected
  in a closed sprint's per-status counts (they read live items).
- **No sprint history per item**: carry-over is audited, but an item only
  remembers its current sprint.
- **Planning is per call** (up to 100 ids); there is no drag and drop between
  the backlog and a sprint.

## 50. Scrum board: what S4-F6 leaves (S4-F6)

- **Fixed columns**: the five columns and their status mapping are code
  (`BOARD_COLUMNS`); no per-project columns, WIP limits or Kanban (S4-F7).
- **Order is the backlog rank**: moving a card inside a column also moves it
  in the project backlog; there is no separate per-board order.
- **No live updates**: the board refreshes after each move and on reload, not
  through push; a concurrent change surfaces as a 409 and a reload.
- **Filters run in memory** over at most 500 cards of the sprint.
- **Board moves bypass custom workflows** (S3-F7 transitions are not applied
  to work item statuses).

## 51. Kanban: what S4-F7 leaves (S4-F7)

- **WIP limits are enforced on Kanban moves only**: editing the status in the
  work item form, bulk actions and Scrum board moves can still exceed them.
- **Columns are the statuses**; no custom columns, split columns or policies
  per column, and S3-F7 workflows are not applied to work item statuses.
- **Flow history is two timestamps**, not a status history: time spent in
  earlier statuses, re-starts and cumulative flow diagrams are not available.
  Items done before S4-F7 have no `startedAt` and stay out of cycle time.
- **Metrics and filters are computed per request** in memory (board capped
  at 500 cards); no live updates between tabs.
- **Board order is the backlog rank**, shared with the backlog and the Scrum
  board (debt 50).

## 52. Development links: what S5-F1 leaves (S5-F1)

- **No provider is connected**: `DevelopmentActivitySource` is a port with no
  adapter; no webhooks, polling or work item key detection in branch names.
- **One generic table**: provider-specific data (PR reviewers, check runs,
  build logs, deployment URLs per environment) is not modelled.
- **References are immutable**: fixing a wrong SHA or number means deleting
  and recording again.
- **No history of status changes** of an artifact beyond the audit log.
- **The consolidated view is paginated** (100 per page in the web) and has no
  timeline grouping per work item or per release.

## 53. Development status: what S5-F2 leaves (S5-F2)

- **Computed per request**: filters derive the status of every linked item
  of the project in memory; large projects will want a cached projection.
- **One precedence for everybody**: no per-project rules (e.g. deployments
  only to `production` count as deployed).
- **PR approval is a status**, not reviews: no reviewer counts or required
  approvals until a provider adapter exists.
- **Badges hide `no_development`** to keep lists readable.

## 54. Code review: what S5-F3 leaves (S5-F3)

- **No line comments or diffs**: comments belong to the review, not to code.
- **Readiness checks access per reviewer** with one query each; large
  reviewer lists will want a batched permission resolution.
- **No re-review on new commits**: a pushed commit does not reset approvals.
- **No sync yet**: `provider`/`externalId` exist but no adapter fills them.

## 55. Builds: what S5-F4 leaves (S5-F4)

- **Redaction is pattern-based**: unknown secret formats can still reach a
  log summary; real adapters should send summaries, not raw logs.
- **Metrics are computed per request** over the window; no rollup table.
- **No re-run**: a terminal build never moves; a re-run is a new build.
- **Pipelines and stages are not modelled**, only whole builds.

## 56. Deployments: what S5-F5 leaves (S5-F5)

- **Environments are minimal**: resolved by S6-F1 (see 57).
- **Rollback is mock-only**: it records a succeeded deployment at once; a real
  adapter will drive it through `pending → deploying`.
- **No rollback of a rollback chain view**: only one level is shown.

## 57. Environments: what S6-F1 leaves (S6-F1)

- **One protection rule**: a protected environment needs `work_items.manage`;
  there are no approvals, required reviewers or deployment windows yet.
- **Health is derived from deployments only**: no probes of the environment
  URL and no external monitoring.
- **No variables or secrets per environment**: metadata refuses anything
  secret-looking; a secret store stays out of scope.
- **`health` filter runs after the query**: fine for tens of environments per
  project, not for thousands.

## 58. Release pipeline: what S6-F2 leaves (S6-F2)

- **Fixed blocking rules**: blocker/critical defects, inactive environments,
  archived releases and failed previous stages; configurable rules are
  Quality Gates (S6-F3).
- **QA per stage matches by environment name**: test runs keep `environment`
  as free text; a foreign key to `environments` would make it exact.
- **One stage per environment**: no parallel stages or skipped environments.

## 59. Quality gates: what S6-F3 leaves (S6-F3)

- **Overrides never expire or get revoked**: the latest override of a release
  in an environment stays effective; expiry or revocation needs a product
  rule.
- **"High" defects are `major`**: the severity model has no `high`.
- **Gates are not versioned**: an edit changes the rules for every release
  at once; the audit log keeps the previous rules.
- **Code review rule looks at the release's work items only**, not at pull
  requests that are not linked to a work item.

## 60. Release approvals: what S6-F4 leaves (S6-F4)

- **Any holder of `releases.approve` can approve as any type**: types are
  not bound to roles or named approvers yet.
- **Approvals do not expire** when the release changes (new build, new
  work items); revoking is manual.
- **No approval override**: a protected environment with rules cannot be
  deployed without the approvals.

## 61. Rollback: what S6-F5 leaves (S6-F5)

- **Local/mock only**: a rollback succeeds at once; a real provider would
  report it `deploying` first.
- **Work items of the target are not re-linked** to the rollback
  deployment, so their development status does not return to `deployed`.
- **Emergency rollbacks are not reviewed afterwards**: no follow-up task or
  notification is created.

## 62. Test plans: what S7-F1 leaves (S7-F1)

- **No run is generated from a plan**: runs are created separately and
  attached; a "create run from plan" action would save a step.
- **Environments of a plan are not matched to runs**: a run can reference an
  environment (`environmentId`, since the S7-F11 debt fix) but nothing checks
  it against the plan.
- **Owner changes are not notified**.

## 63. Test cycles: what S7-F2 leaves (S7-F2)

- **A run's environment is not checked against the cycle environment**
  (runs carry an optional `environmentId` since the S7-F11 debt fix, but it is
  not validated against the cycle).
- **No "create run from cycle" action**.
- **An environment referenced by a cycle cannot be deleted** (foreign key);
  it can still be archived.

## 64. Parameterized tests: what S7-F3 leaves (S7-F3)

- **Parameters are not interpolated into step text**; the tester reads the
  values next to the steps.
- **No per-parameter history view**: past definitions live in run snapshots
  and in the audit log, not in a case version table (future versioning can
  read them from there).
- **Plans and cycles aggregate rows per case** (worst row in the newest run);
  there is no per-row coverage metric yet.
- **Automation ingestion ignores datasets**: imported results map to the
  plain execution of a case.

## 65. Test case versions: what S7-F4 leaves (S7-F4)

- **Recovered versions are partial**: versions rebuilt from run snapshots
  during the backfill have no description nor dataset, and versions never
  executed before S7-F4 are not recoverable at all.
- **Frozen scope created before S7-F4** whose version could not be recovered
  keeps `testCaseVersionId` empty (the version number is still stored).
- **Imports record versions without a reason**; the deferred trigger only
  knows the creator.
- **No side-by-side text diff**: the diff is per field and per step position,
  so inserting a step in the middle shows every following step as changed.

## 66. Exploratory sessions: what S7-F5 leaves (S7-F5)

- **Attachments are metadata only** (label and URL); uploading files to a
  session is not wired to the attachments module yet.
- **A defect created from a finding has no requirement links** and no
  assignee; it is edited on the Defects page afterwards.
- **Findings cannot be edited**, only recorded and related to a defect.
- **The one-active-session rule is per project**, not per organization.

## 67. Flaky detection: what S7-F6 leaves (S7-F6)

- **Computed on every read for the whole project** — resolved in S8-F1 when
  `PROJECTIONS_ENABLED=true`: the views per source are stored and refreshed
  by the projections worker (entry 76). Lists filtered by suite or text are
  still computed live, and filtering and sorting still happen in memory.
- **The rules are global constants** — resolved in S8-F3: window, minimum
  results, flips, flip rate and failing tail are per-project settings
  (entry 78).
- **Retries inside one run count as separate results**; a JUnit report that
  already folds retries into one outcome hides that flakiness.
- **Marks have no optimistic locking**: two people marking at once both
  append, and the newest one wins (both stay in the history and audit).

## 68. Password recovery: what the login findings leave

- **The mock link is an account takeover aid outside production**: with
  `EMAIL_PROVIDER=mock` and `NODE_ENV` not `production`, anyone who knows an
  address can reset it from the response. Staging must not hold real
  accounts; a real email provider removes the need for it.
- **Timing is not equalized**: a known address does a few more writes (token,
  audit, ledger row) than an unknown one before answering.
- **Expired and spent tokens are not swept**; they are small and indexed, but
  a periodic cleanup would keep the table bounded.

## 69. i18n: what is still in English

Every product page, the navigation, the auth screens and the `packages/ui`
defaults use catalog keys in English and Spanish. What remains:

- **API error messages.** Screens show API errors through `ApiError.message`,
  translated by `error.code` in `apps/web/src/i18n/api-errors.ts`. English
  keeps the API's own, more specific message; Spanish shows the per-code text
  (less specific: "Ya existe un recurso con esos valores." instead of naming
  the suite). The ingest-only codes (`INVALID_REPORT`, `REPORT_TOO_LARGE`),
  `ORGANIZATION_CONTEXT_REQUIRED`, `TOKEN_REUSE_DETECTED` and `MFA_REQUIRED`
  are not shown by the Web as text and fall back to `apiError.unknown`.
  `details[].message` of a `VALIDATION_ERROR` (used by Integrations) now goes
  through `validationMessage()`, so Zod's default messages (length, required,
  email, URL, type, enum, number bounds) are translated; a custom schema
  message not listed there stays English. Fix: a machine-readable reason per error (e.g. `reason:
'suite_name_taken'`) in the error body.
- **Validation messages** are mapped only for the messages the Web shows
  today (password policy, parameter cell types, Zod length/required/email
  defaults) in `apps/web/src/i18n/validation.ts`. A new schema message
  appears in English until it is added there.
- **Dates and numbers.** Dates/times go through `formatDateTime()` and counts
  through `formatNumber()` in `apps/web/src/i18n/format.ts` (active language,
  not the browser), and billing amounts use `intlLocale()`. The analytics
  chart helpers (`components/analytics/charts.tsx`) use the same locale.
- **Plurals.** `translate()` resolves `{n, plural, one {# item} other {# items}}`
  with `Intl.PluralRules`; only the `one`/`other` categories are supported,
  which is enough for English and Spanish.
- **Technical terms** kept in English on purpose in Spanish: Release(s),
  Sprint(s), Backlog, Kanban, Commit, Pull request, Rollback, CI, JUnit and
  Playwright. Build, Quality gate, Work item, API key and Test(s) are
  translated (Compilación, Puerta de calidad, Elemento de trabajo, Clave de API,
  Prueba(s)).
- **Bundle size:** both catalogs ship in the main chunk (~2,000 keys each);
  loading the non-default catalog lazily would trim the first load.

## 70. QA metrics dashboard: what the first version leaves

The S7-F7 dashboard computes everything on read. Known limits:

- **Cost.** Plan and cycle progress reuse the per-plan and per-cycle services
  (at most 20 of each, one transaction per row), and flaky counts and flaky
  evolution classify every executed case in memory. Fine for hundreds of cases
  and runs; tens of thousands need a materialized projection.
- **Environment filter on runs** — resolved in S8-F1: the dashboard matches
  `test_runs.environmentId` (or a cycle in that environment), like coverage
  gaps. Legacy runs with only the free text are not attributed (entry 75).
- **Flaky scope.** Flaky counts follow the S7-F6 window per case and ignore the
  period and the run filters; flaky evolution uses the detected status only
  (manual marks are not replayed in time).
- **Fixed thresholds** — resolved in S8-F3: the minimum verdicts for rates,
  the minimum executed cases for defect density and the default period are
  per-project settings (entry 78).
- **Charts.** The trend and the flaky evolution are tables plus the existing
  dependency-free bar list; there is no line chart for them yet.

## 71. Staging stabilization: what the block leaves

- **Brand.** The product is **Veritest** with the approved logo
  (`apps/web/src/branding.ts`, images in `public/brand/`: `logo.png` full,
  `mark.png` symbol, `favicon.png`), PNGs cut from the supplied artwork. An
  SVG export of the logo would be sharper at every size. Internal identifiers
  (`@qa-flow-hub/*` packages, the repository, the `qa-flow-hub:refresh` lock,
  the `qafh_refresh` cookie, the "qa-flow-hub CSV" import parser id) keep the
  old name on purpose: renaming them breaks stored sessions, imports and
  deployments for no visible gain.
- **No avatar upload.** The profile now edits the name (`PATCH /auth/me`),
  and the Web shows `avatarUrl` with initials as the fallback, but there is no
  upload: user images are not tenant data, so the tenant-scoped attachments
  storage does not fit, and they need size/type checks and resizing. The CSP
  (`img-src 'self' data: blob:`) blocks pictures on external hosts, so a URL
  field would be useless. Decision (product owner): keep the initials avatar
  for now; photo storage/upload is out of scope until asked for.
- **Organization capabilities.** `ORGANIZATION_CAPABILITY_ROLES` in
  `@qa-flow-hub/shared` is the one rule for organization-level actions
  (projects, organization settings, members, billing read/manage, audit log,
  notification deliveries, seeing every project). The API's `@Roles` guards
  and the services that check a role read it; the session carries the derived
  `capabilities`, and the Web reads them through `hasCapability()` (falling
  back to the same shared rule for an older stored session). Integrations use
  the permission matrix (`integrations.manage`) instead. Project-level
  actions keep using `GET /permissions/me`.
- **Role changes reach an open tab within minutes, not instantly.** The Web
  reloads `/auth/me` and the project permissions on focus (at most every
  30 s), every 5 minutes, and right after any 403. There is no push channel;
  the access token still carries the role until it expires, but the guards
  read the membership from the database on every request, so the API is
  never stale.
- **Suspended memberships are listed, not actionable.** `GET /auth/memberships`
  returns them with their status for the profile; the session's
  `organizations` stays active-only, because that is the list the guards trust.
- **Destructive deletes stay out of the UI** (projects, releases, test runs,
  defects, test cases): see `docs/crud-matrix.md`. A data-retention purge job
  would be the place for real deletion.
- **Registration reveals that an email is taken.** `DUPLICATE_RESOURCE` now
  carries `details: [{ path: "email" }]`, and the Web shows "An account with
  this email already exists". This is the existing behaviour of the 409 made
  explicit, not a new leak: hiding it would need an email-verification signup
  flow (always answer "check your inbox"), which is a product decision.
  Login and password reset keep their anti-enumeration answers.
- **Test-run editing.** The run page edits name, description, milestone,
  environment and release of planned or in-progress runs; the release picker
  lists only open releases (`isOpenRelease`), the rule the API enforces.

## 72. Release readiness report: what the first version leaves

- **Coverage comes from coverage gaps** since the S7-F11 debt fix (entry 75);
  the original requirement rules described in S7-F8 were replaced.
- **Thresholds are global constants** — resolved in S8-F3: per-project
  minimum verdicts, maximum failed rate and rule severities (entry 78).
  Per-release thresholds do not exist.
- **No "required" plans or cycles** — resolved in S8-F3: `readinessRequired`
  on plans (default `false`) and cycles (default `true`).
- **Gates are evaluated for the default environment only** — resolved in
  S8-F3: one configurable gate environment per project; readiness for several
  environments at once is not shown (entry 78).
- **Only bug findings without a defect count as open findings.** Notes,
  questions and ideas from exploratory sessions do not affect the decision.
- **Query volume grows with plans and cycles:** progress is computed per plan
  and per cycle with the existing services. Fine for a handful per release; a
  batched progress query would help at scale.
- **History** — resolved in S8-F2: publication stores an immutable readiness
  snapshot in the same transaction, and open releases can be captured on
  demand (entry 77).
- **The printable view is the export.** There is no server-side PDF.

## 73. Risk-based testing: what the first version leaves

Resolved by the S7-F9 debt fix (migration
`20270516100000_risk_settings_history_links`):

- Weights, thresholds, windows and the default probability are per project
  (`risk_settings`, defaults = the original constants).
- "Recent change" uses versions, audited content edits and linked
  development, not `updatedAt`; creation no longer counts.
- Risk history and project trend come from change-point `risk_snapshots`.
- Work items count test cases linked directly (`work_item_test_cases`).
- Defect severities and change sources are translated in EN/ES.
- Plan/cycle views only list requirements in the plan's real scope.

Still open:

- **The current risk is computed on every read** unless
  `PROJECTIONS_ENABLED=true` (S8-F1, entry 76), which stores it per project.
- **Snapshots written on read** — resolved in S8-F2: the history worker
  appends a row when score or level changes, with factors and configuration.
  A point's time is still when the worker observed the change (entry 77).
- **Test case versions are not diffed:** any version after the first counts
  as a content change. Requirement versions are compared field by field.
- **Any linked development artifact counts** as a change; its size or kind
  is not weighed.
- **Changing the configuration does not rewrite history;** the new scores
  appear as new points.
- **Plans and cycles still have no direct requirement link;** their scope is
  derived from their cases and their release's work items.
- **No bulk editing** of risk inputs; each item is assessed one by one.

## 74. Test case review & approval: what the first version leaves

Resolved by the S7-F10 debt fix (migration
`20270530100000_test_case_review_policy`):

- Approval can be enforced per project (`reviewRequired`) in plans, cycles
  and runs of a plan, with a structured `TEST_CASE_NOT_APPROVED` error.
- Approval rule per project: unanimous or a minimum of N approvals,
  snapshotted per round.
- Self-approval is an explicit, documented policy (`forbidden`).
- Reviewers and authors get review notifications through the existing
  ledger, with their own preference.
- Review state is a 0-point risk signal and, when required, a readiness
  warning.

Still open:

- **No self-approval exception:** a one-lead project still needs a second
  approver; an audited admin exception would be a new policy value.
- **Threaded comments and comment editing** are not supported; comments are
  flat and append-only.
- **No bulk submit or bulk approve** for a legacy suite.
- **Exports and imports ignore the review workflow** (state, rounds,
  decisions).
- **Any content version invalidates the approval,** even a trivial wording
  fix; versions are not diffed for relevance.
- **Standalone runs are not controlled:** a run outside any plan can still
  execute unapproved cases even with `reviewRequired`.
- **No required reviewers.** (Reminders for open reviews: S8-F5, entry 80.)

## 75. Coverage gap detection: what the first version leaves

S7-F11 (migration `20270606100000_coverage_gap_settings`) derives gaps on read
from traceability, work item links, risk, review policy and run results.

Still open:

- **Computed on every read** unless `PROJECTIONS_ENABLED=true` (S8-F1, entry
  76), which stores the gaps per evidence scope; acceptances and filters are
  still applied on each read.
- **Gap history and trend** — resolved in S8-F2 (gap events and a replayed
  trend, entry 77). Critical gap and expiry notifications: S8-F5, entry 80.
- **Plans and cycles have no direct requirement link:** their scope reaches
  requirements only through their cases.
- **Legacy runs without a stable environment:** the debt fix
  (`20270613100000_coverage_gap_acceptances_run_environment`) backfilled
  `test_runs.environmentId` only where the free text matched exactly one live
  environment of the project (trimmed, case-insensitive). Runs with no or an
  ambiguous match keep only the text and are not attributed by the
  environment filter until someone picks the environment in the run's edit form.
- **Acceptances are tied to the gap id** (`type:entityType:entityId`): if the
  reason changes (for example `never_executed` → `stale`) the acceptance still
  applies; if the type changes (escalation by risk) it does not.
- **No admin override for critical uncovered gaps:** an accepted
  `critical_risk_uncovered` (or failing coverage of a critical item) keeps
  blocking; the only way out is coverage or lowering the assessed risk.
- **No reminders when an acceptance is about to expire.**
- **Messages are English in the API;** the Web localizes from the reason code
  and values.

## 76. Incremental projections: what S8-F1 leaves

S8-F1 (migration `20270620100000_incremental_projections`, ADR 0026) stores
coverage gaps, risk and flaky status, invalidated by trigger marks and time
windows. Off by default.

- **Off by default.** Production keeps computing live until
  `PROJECTIONS_ENABLED=true` is set; the deployment configuration was not
  changed in this phase.
- **Coarse invalidation:** any write to any watched table of a project makes
  all of its projections stale, including writes that cannot change them
  (assignments, descriptions). Cheap to rebuild today; finer marks are an
  option if S8-F6 measurements show churn.
- **New input tables need the trigger.** A table that starts feeding gaps,
  risk or flaky without `projection_mark_dirty()` is only caught by
  `PROJECTIONS_FRESHNESS_MS` (one hour by default).
- **The first read after a write still computes live** unless the worker ran
  in between; the worker refreshes only rows read in the last seven days.
- **`detectedAt` of a served gap** is when the projection was computed, not
  the request time.
- **Risk history during computation** — resolved in S8-F2: only the history
  worker writes it.
- **No metrics yet** for rebuild duration, hit ratio or backlog beyond the
  status endpoint; they belong to S8-F6.
- **Flaky lists filtered by suite or free text,** QA metrics execution and
  defect KPIs, and readiness itself (plans, cycles, gates, defects) are still
  computed on read.
- **A failing scope** (for example a deleted release) keeps retrying every
  lease until nobody reads it for seven days; it only records `lastError`.
- **Marks are per transaction:** a very busy project accumulates marks until
  the next worker pass; prune handles 200 projects per pass.

## 77. Historical snapshots and trends: what S8-F2 leaves

S8-F2 (migration `20270627100000_historical_snapshots`, ADR 0027) stores
readiness snapshots, coverage gap events, project quality points and risk
history written by the history worker.

- **The snapshot reflects the start of the publish request.** The readiness
  evidence is computed before the release row is locked (to keep the lock
  short); a write that commits between that read and the commit is not in the
  snapshot.
- **History times are observation times** (up to one worker interval, 60 s,
  after the write) except acceptance, revocation and expiry, which carry their
  own time. With the worker disabled, no history is written at all.
- **No retroactive history:** releases published before S8-F2 show "no
  snapshot"; trends start at each project's first pass (`baseline`).
- **Risk rows are change points on score and level only:** a factor change
  that leaves the score and level equal is not recorded. Rows before S8-F2
  have no factors or configuration.
- **Coverage trend replays every event** since tracking started up to `to`;
  fine for months of events, a periodic checkpoint would help at scale
  (S8-F6 measurements).
- **Quality metrics are project-wide:** no per-release or per-environment
  quality trend.
- **No retention policy:** history is kept indefinitely.
- **Gap history is per item** (all families); there is no history of a gap
  that existed only between two worker passes.
- **Snapshots cannot be compared side by side** in the Web; each opens in the
  printable view.
- **Debt 76** (coarse invalidation, projection metrics) is unchanged; the
  history worker reuses the same per-project marks, so any write makes a
  project due.

## 78. Project quality configuration: what S8-F3 leaves

S8-F3 (migration `20270704100000_project_quality_settings`, ADR 0028) moves
the readiness, flaky and QA metrics constants into one versioned row per
project.

- **One gate environment per project**, not per release: readiness cannot
  show several environments side by side.
- **Blockers cannot be relaxed** by design (failed required gate, open
  blocker/critical defect, failed rate, required plans/cycles, critical
  coverage gaps); only the ten warning rules are configurable.
- **No per-release overrides** and no configuration templates shared between
  projects (an organization-level default would need S8-F4).
- **Changing the configuration does not re-decide the past:** snapshots keep
  their settings, but live views (QA metrics period, flaky status) are always
  computed with the current version; there is no "view as of version N".
- **Coverage gap, risk and review settings stay in their own tables** with
  their own versions and audit; a snapshot stores each one, but there is no
  single version number for all of them.
- **The flaky window is applied in SQL per request**; projections (S8-F1)
  are invalidated on any settings write, as for any write (debt 76).
- **Snapshots before S8-F3** (schema 1) show "configuration not recorded".

## 79. Organization analytics: what S8-F4 leaves

S8-F4 (no migration, ADR 0029) adds the organization portfolio, read from the
latest S8-F2 quality point of each visible project.

- **Freshness follows the history worker** (60 s by default): a write shows
  on the portfolio after the next pass. Open defects are the only live
  count. A project the worker has not processed yet is "not tracked yet".
- **No environment filter:** quality points are per project; an
  environment dimension would need per-environment points (S8-F2 debt 77).
- **Readiness is the latest snapshot only:** a release without a manual or
  publication snapshot is "not captured"; the portfolio never computes a live
  decision.
- **Practical limits per request:** 100 releases listed, 20 000 range points
  and 5 000 range snapshots. The point limit is global, not per project, so a
  very long range over many busy projects can cut the oldest points of some
  projects; the weekly buckets above 62 days keep the response small, but
  the read is not yet down-sampled in SQL.
- **The trend compares two points** (start and end of the range): a dip in
  the middle that recovered shows as "stable".
- **No p95 measurement yet:** the request runs a fixed set of batched
  statements; the benchmark against the 800 ms target is S8-F6.
- **The existing `GET /dashboard/organization` is unchanged** and still
  computes its own counts; folding it into the portfolio is left for later.
- **No saved views or organization-level thresholds**; health uses each
  project's own S8-F3 configuration (debt 78 unchanged).

## 80. Operational notifications: what S8-F5 leaves

S8-F5 (migration `20270711100000_operational_notifications`, ADR 0030) sends
four quality alerts through the existing ledger, outbox and preferences.

- **Latency follows the history worker:** an alert goes out after the next
  pass (60 s by default); expiry notices and stale reviews can be up to a day
  late for a project without changes.
- **Look-back of 6 hours:** a gap event older than that when the scan first
  runs (worker down for longer) is never announced.
- **One notice per acceptance and per review round:** no second reminder
  ("still open after 10 days") and no digest.
- **Email only:** no in-app badge count or push; the Notifications page is
  the ledger with read state.
- **Critical gaps alert for the whole project,** not per release scope; no
  per-user subscription to a project or release.
- **The scan runs with owner authority and no user** (`runAsSystem`); it
  reads the whole tenant and relies on per-recipient checks.
- **No localization of the emails:** templates are English; the Web titles
  and descriptions are EN/ES.
- **Automatic snapshots are not in the portfolio:** it keeps reading the
  latest manual or publication snapshot (S8-F4 rule), so a release can show
  "not captured" while release detail lists automatic snapshots.
- Debt 79 is unchanged.

## 81. Performance and operations: what S8-F6 leaves

S8-F6 (migration `20270718100000_operational_metrics`, ADR 0031) measured the
platform on a deterministic dataset and made the workers observable. Results
and method: [`performance.md`](performance.md).

- **QA metrics met its budget with the `qa_metrics` projection** (migration
  `20270725100000_qa_metrics_projection`): p95 42 ms in the full benchmark,
  744 ms before (see `performance.md`). What it leaves:
  - **Rebuild cost after writes:** one rebuild reads every result of the
    project and every run case of its plans and cycles (~0.9 s on `PERF`). The
    worker usually pays it; a QA metrics read that arrives before the worker
    rebuilds a stale projection pays it once, as S8-F1 projections do. A
    project receiving results continuously rebuilds once per worker pass.
  - **Whole-history payload:** the stored transitions cover the whole history
    of the project (~113 KiB on `PERF`, growing with status changes and with
    plans/cycles). Fine at this size; very old projects may want a horizon.
  - **Live safety net:** flaky rules that differ from the stored ones, or a
    plan/cycle missing from the payload (only possible in a race between a
    write and a rebuild), are computed live for that request.
- **Release readiness is close to its budget** (p95 0.44–0.71 s between
  runs, budget 500 ms) and returns ~700 KiB on the benchmark release: every
  case of every required plan/cycle is in the payload. Pagination of the
  case lists or a summary-only variant would cut both.
- **Planner hints in two queries:** `force_custom_plan` and
  `enable_nestloop = off` (`SET LOCAL`) in the live QA metrics evolution,
  `enable_nestloop = off` in the projection builder's sample query. They
  compensate for RLS hiding the selectivity; re-check them on every
  PostgreSQL upgrade.
- **Query counts are per process:** `db_queries_total` also counts the
  workers' queries, so the benchmark's "queries per request" is an upper
  bound. The notifications list (~259) and the test runs list (~115) issue
  many statements per page while meeting their budgets; worth batching.
- **The projection cache is per process:** replicas warm separately and
  memory is bounded by `PROJECTIONS_CACHE_MB`, not shared.
- **The legacy organization dashboard** (`GET /dashboard/organization`) is
  still computed live (now ~0.25–0.3 s); the S8-F4 portfolio is the
  projection-backed view.
- **No benchmark in CI:** run by hand; a shared runner gives noise, a
  dedicated runner was out of scope.
- **Tracing is request-id correlation only:** no OpenTelemetry spans, no
  propagation to the email provider; worker pass logs are at `log` level, so
  `LOG_LEVEL=warn` keeps only failures (the metrics still count every pass).
- **Drills are manual:** the restore drill and the worker-restart drill are
  documented and were run once on the benchmark dataset; nothing schedules
  them.
- Debt 80 is unchanged.
