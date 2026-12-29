# Permissions matrix

Six roles, which since S2-F8 are **presets of a permission catalogue**: each
role maps to a fixed set of `<module>.<action>` permissions, and a project can
grant or revoke single permissions per member (see
[Granular permissions](#granular-permissions-s2-f8) below). The reasoning is in
[`backend-course/13-authorization-and-roles.md`](backend-course/13-authorization-and-roles.md);
`@Roles` stays valid next to the new `@RequirePermission`.

Roles are scoped to an **organization**, and may be overridden **per project**.
The same person can be a `qa_lead` in one organization and a `viewer` in
another — and, inside one organization, a `qa_lead` on the mobile project and a
`viewer` on the web one.

## Roles

| Role                 | Intended for                                                 |
| -------------------- | ------------------------------------------------------------ |
| `organization_owner` | Whoever signed up. Billing and the organization's existence. |
| `organization_admin` | Day-to-day administration: members, projects, settings.      |
| `project_manager`    | Owns a project's scope: requirements, planning, releases.    |
| `qa_lead`            | Owns test design and execution planning.                     |
| `tester`             | Executes tests and reports defects.                          |
| `viewer`             | Read-only. Stakeholders, clients, auditors.                  |

## Matrix

`✓` allowed · `own` only the rows they created or are assigned · `—` denied

| Action                                                       | owner | admin | proj. manager | qa_lead | tester | viewer |
| ------------------------------------------------------------ | :---: | :---: | :-----------: | :-----: | :----: | :----: |
| **Organization**                                             |       |       |               |         |        |        |
| Rename                                                       |   ✓   |   —   |       —       |    —    |   —    |   —    |
| Read plan, usage and invoices (`/billing`)                   |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| Download simulated invoice PDF (`/billing/invoices/:id/pdf`) |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| Checkout, change plan, cancel, resume                        |   ✓   |   —   |       —       |    —    |   —    |   —    |
| Delete organization                                          |   ✓   |   —   |       —       |    —    |   —    |   —    |
| View members                                                 |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| Invite / revoke invitation                                   |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| Change a member's role                                       |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| Remove a member                                              |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| **Projects**                                                 |       |       |               |         |        |        |
| Create                                                       |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| Edit, archive                                                |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| View                                                         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| Manage project members                                       |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| **Requirements**                                             |       |       |               |         |        |        |
| Create, edit, delete                                         |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| Approve (status change)                                      |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| View, view history                                           |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| **Suites, sections, cases, steps**                           |       |       |               |         |        |        |
| Create, edit, duplicate                                      |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| Archive, delete                                              |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| View                                                         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| **Test runs**                                                |       |       |               |         |        |        |
| Create, close, delete                                        |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| Assign cases to testers                                      |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| Record a result                                              |   ✓   |   ✓   |       ✓       |    ✓    |  own   |   —    |
| View                                                         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| **Defects**                                                  |       |       |               |         |        |        |
| Create                                                       |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| Edit any                                                     |   ✓   |   ✓   |       ✓       |    ✓    |  own   |   —    |
| Change status, assign                                        |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| View                                                         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| **Traceability**                                             |       |       |               |         |        |        |
| Create or remove links                                       |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| View the matrix                                              |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| **Audit log**                                                |       |       |               |         |        |        |
| Read                                                         |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| **Integrations**                                             |       |       |               |         |        |        |
| Configure a connection                                       |   ✓   |   ✓   |       —       |    —    |   —    |   —    |

Simulated invoice PDF (V2): `GET /billing/invoices/:id/pdf?locale=en|es` uses
the same `readBilling` roles as the invoice list. It is generated on demand
from the persisted row (no storage, no public URL, no token in the URL), only
for invoices of the active organization issued by the mock provider; another
organization's id, an unknown id or a non-mock invoice is 404 (tenant filter
plus RLS). The PDF says «SIMULATION / NOT A TAX INVOICE» / «SIMULACIÓN / SIN
VALIDEZ FISCAL», uses `Invoice.id` as its non-fiscal reference (the mock's
`number` comes from an in-memory sequence that restarts) and prints no taxes,
tax ids, fiscal series, QR codes or personal data.

## Where each rule is enforced

Two different mechanisms, and the distinction matters:

**Route-level** — the `✓`/`—` columns. Declared with `@Roles(...)` on the
handler and checked by `RolesGuard` before the handler runs. It only needs the
caller's role, so it needs no database read beyond the membership lookup the
organization guard already did.

**Object-level** — every `own`. "A tester may edit their own result but not
somebody else's" cannot be answered without loading the object, so it lives in
the service. Putting it in a guard would mean fetching the row twice and
scattering a business rule away from the code that owns it.

## Project-scoped roles

A row in `ProjectMember` says "inside this project, treat this person as _this_
role instead". It may raise or lower them, and it applies to exactly one
project. Revoking the row returns them to their organization role; there is no
separate "removed from project" state, because a member who can read every
project in the organization already could.

The effective role is resolved by `ProjectAccessService`:

```
effectiveRole(project) =
  organization_owner            -> organization_owner   (never narrowed)
  ProjectMember.role, if any    -> that role
  otherwise                     -> the organization role
```

Enforcement is split, and the split is forced by a real constraint rather than
chosen: for most routes the project is a property of the entity being touched
(`PATCH /test-cases/:id` names no project), so no guard can know it without
loading that entity.

1. `RolesGuard` checks the organization role. If it passes, the request
   continues.
2. If it fails on a route marked `@ProjectScoped`, the guard asks whether _any_
   grant the caller holds would allow the action. This is what makes a grant
   able to raise somebody, and it is deliberately weaker than the final answer.
3. The service loads the entity, resolves the project, and re-applies the very
   same `@Roles` list to the effective role — `assertRouteAccess()`. This is the
   authoritative check, and the resolved role is memoized per request.

The contract a `@ProjectScoped` route signs is therefore: it **must** reach
`assertRouteAccess()` before it writes. `POST /projects` is deliberately _not_
project-scoped — there is no project yet, so no grant may become permission to
create one.

Rules on granting, all enforced in `ProjectMembersService`:

- the target must be an active member of the organization;
- nobody grants a role more powerful than their own effective role here;
- nobody changes their own project role;
- an `organization_owner` is never narrowed;
- an archived project is read-only, including its access list;
- every grant, change and revocation is an audited `role_change`.

## Invariants that override the matrix

Rules that hold even for an owner:

- **The last owner cannot be removed or demoted.** An organization with no owner
  cannot be administered again without support intervention.
  (`OrganizationMembersRepository.countOwners`.)
- **Nobody can grant a role above their own.** An admin cannot mint an owner.
- **Test results are never editable or deletable**, by anybody. They are the
  historical record; a correction is a new result.
- **Audit entries are never editable or deletable**, by anybody.

## Granular permissions (S2-F8)

`effective = ROLE_PERMISSIONS[effective role] + project grants − project revokes`;
`organization_owner` always holds the whole catalogue. Overrides exist only per
(project, user) — never per organization.

| Permission             | owner | admin | proj. manager | qa_lead | tester | viewer |
| ---------------------- | :---: | :---: | :-----------: | :-----: | :----: | :----: |
| `requirements.read`    |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `requirements.write`   |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `requirements.manage`  |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `test_design.read`     |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `test_design.write`    |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `test_design.manage`   |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `testruns.read`        |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `testruns.create`      |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `testruns.execute`     |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `testruns.manage`      |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `defects.read`         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `defects.create`       |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `defects.manage`       |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `traceability.read`    |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `traceability.manage`  |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `attachments.read`     |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `attachments.upload`   |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `attachments.delete`   |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `integrations.read`    |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `integrations.manage`  |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| `members.read`         |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `members.manage`       |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `project.manage`       |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `notifications.manage` |   ✓   |   ✓   |       —       |    —    |   —    |   —    |
| `analytics.read`       |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `risk.manage`          |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `test_design.submit`   |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `test_design.review`   |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `test_design.approve`  |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `test_design.import`   |   ✓   |   ✓   |       ✓       |    ✓    |   —    |   —    |
| `data.export`          |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `api_keys.manage`      |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `releases.read`        |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `releases.manage`      |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `customization.manage` |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `work_items.read`      |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   ✓    |
| `work_items.write`     |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |
| `work_items.manage`    |   ✓   |   ✓   |       ✓       |    —    |   —    |   —    |
| `code_reviews.review`  |   ✓   |   ✓   |       ✓       |    ✓    |   ✓    |   —    |

The table is `ROLE_PERMISSIONS` in `packages/shared`; it was derived from the
`@Roles` lists the routes carried before, so an installation without overrides
behaves exactly as it did. Object-level `own` rules above still apply on top.

Rules on overrides (`ProjectPermissionsService`): nobody edits their own; an
owner is never touched; nobody edits a member above their own effective role;
a grant must be a permission the actor effectively holds in that project;
archived projects are read-only; every change is an audited `role_change`.

### Import and export (S3-F1)

- `test_design.import` covers the dry run, the commit, the job history and the
  limits of `/projects/:projectId/imports`. A commit is also refused unless the
  caller is the member who ran the dry run and still holds the permission.
- Every CSV export needs `data.export` **and** the read permission of what it
  exports (`test_design.read`, `testruns.read` or `traceability.read`). Revoking
  `data.export` for one member in one project keeps their read access and
  removes only the downloads; the web client hides the export and print links.

### API keys and ingestion (S3-F3)

- Requirement ↔ work item links (S4-F4) need `work_items.write` plus
  `requirements.read` on the project to link or unlink, and read on both
  sides to list; no new permission.
- Sprints (S4-F5): reading needs `work_items.read`, planning items into or
  out of a sprint `work_items.write`, and creating, editing, starting,
  completing or cancelling a sprint `work_items.manage`; no new permission.
- Scrum board (S4-F6): reading needs `work_items.read` and moving cards
  `work_items.write`; without it the web board is read-only.
- Work item QA loop (Veritest cut 1): `GET /work-items/:id/history` needs
  `work_items.read`, so the whole team sees who moved an item and when
  without the organization audit log (owner/admin only). The linked test
  cases of an item carry their newest result only with `testruns.read`
  (`lastResultAvailable: false` otherwise, shown as "Result not available"
  rather than "Not executed yet") and their open defects only with
  `defects.read`; otherwise those stay empty.
- Kanban board (S4-F7): reading needs `work_items.read`, moving cards
  `work_items.write` (read-only without it) and changing WIP limits
  `work_items.manage`; no new permission.
- Development links (S5-F1): reading needs `work_items.read`; recording,
  editing, linking and unlinking artifacts `work_items.write`; deleting an
  artifact `work_items.manage`; no new permission.
- Code reviews (S5-F3): reading needs `work_items.read`; opening, editing,
  reviewers, comments and work item links `work_items.write`; approving,
  requesting changes or revoking one's own decision the new
  `code_reviews.review` (default from `tester` up) and being an assigned
  reviewer who is not the author; dismissing a decision or a review,
  deleting it and the project approval rule `work_items.manage`. Approvals
  of a reviewer who lost access or `code_reviews.review` stop counting.
- `work_items.write` covers creating and editing work items, moving them
  between statuses, in the hierarchy and into open releases;
  `work_items.manage` adds soft deletion. Reordering the backlog and bulk
  edits need `work_items.write`.
- `customization.manage` covers creating, editing, archiving and restoring
  custom field definitions and saving the defect workflow of a project.
  Reading them needs only project visibility.
- `api_keys.manage` covers listing, creating and revoking the keys of a project
  and reading its ingestion history; it needs the project to be visible.
- A key is not a member: its only capability is the scope `results:ingest` on
  its own project. `POST /ingest/junit` and `/ingest/playwright` ignore user
  sessions and organization headers.

## Project visibility (S3-F2)

| Organization role                                | Sees a project when…                        |
| ------------------------------------------------ | ------------------------------------------- |
| `organization_owner`, `organization_admin`       | always, every project of the organization   |
| `project_manager`, `qa_lead`, `tester`, `viewer` | they hold a grant in it (`project_members`) |

- A grant with `role: null` gives access with the organization role; a grant
  with a role gives access with that role (narrower or wider, within the
  granter's own power).
- Removing a grant removes the project and its overrides immediately. Removing
  an organization member removes every grant and override they held there, so
  a reinvited member starts with no projects.
- A project the caller cannot see is answered like an id that does not exist:
  `GET /projects/:id` and every entity route return the same 404; lists that
  take a `projectId` return the same empty page; dashboards neither name nor
  count it. Archived projects follow the same rule.
- The project list filters (`status`, `createdById`, inclusive
  `createdFrom`/`createdTo`) only narrow the projects the caller already sees,
  and `GET /projects/creators` names only the creators of those projects, so
  neither reveals a hidden project or its author. A project whose creator was
  never recorded (older than the column and absent from the audit trail) has
  `createdBy: null` and never matches a creator filter.
- The project summary (`/projects/:id` in the Web) adds no endpoint or
  permission: it reads `GET /projects/:id` (same 404 for a hidden or foreign
  project) and, only with `members.read` in that project, the project access
  list, showing the members with `hasAccess` and their `effectiveRole`. Its
  shortcuts open the existing Project access and Work items screens (the latter
  only with `work_items.write`, which assigning a task already needs); those
  screens and the API keep enforcing every change.
- The project lead and planned start/delivery days are edited through the
  existing `PATCH /projects/:id` (`project.manage`, active projects only) and
  audited like any project update. The lead must be an active member who
  already sees the project (owner/admin, or a project grant), otherwise 400;
  naming a lead grants no access and changes no role. The Web offers only the
  members with `hasAccess`. Dates are calendar days (`YYYY-MM-DD`, a `DATE`
  column), start ≤ delivery when both are set; `null` clears any of the three.
- The planned budget (an exact `NUMERIC(15,3)` amount and its ISO 4217
  currency, both or neither) is a planning figure, not spending, billing or a
  charge. There is no money-specific permission, so `project.manage` gates it
  both ways: it is written through the same `PATCH /projects/:id` (active
  projects only) and returned only by `GET /projects/:id` and that `PATCH`
  when the caller holds `project.manage` in the project. Everyone else, and
  every list, gets `plannedBudgetAvailable: false` with `plannedBudget: null`,
  so the Web shows "Not available" rather than a zero. Amounts travel as
  decimal strings; zero is a budget and `null` clears both parts.
- The project progress in the summary reads `GET /work-items/progress`
  (`work_items.read`, project-scoped like every work item route): done over
  every live, non-cancelled work item of that project, counted in one
  aggregate query. A hidden or foreign project is a 404; without the
  permission it is a 403 and the Web shows "Not available" without asking.
- The "Delivery overdue" warning in the summary is derived in the Web from
  the project it already reads (`GET /projects/:id`): an active project whose
  planned delivery day is before the viewer's calendar day. It needs no
  permission beyond seeing the project and calls nothing else.
- The "Milestones" block of the summary lists the project's releases (the
  only per-project entity with a status and a target date; test run
  milestones are free labels) through `GET /releases?sort=target_date`
  (`releases.read`, project-scoped, paginated): nearest target day first,
  undated last. Without `releases.read` the Web shows "Not available" without
  asking; "Manage releases" opens the Releases screen with `releases.manage`.
- Overrides can only be set for a member who can see the project (409
  otherwise), and work (defects, run cases) can only be assigned to such a
  member (400), so a notification never names a project to a person who cannot
  open it.
- The project access page lists every organization member on purpose, with
  `hasAccess`: it is where access is given, and it needs `members.read` in a
  project the caller can see.

## Not implemented yet

- **Database-enforced project visibility.** RLS isolates organizations; project
  visibility is enforced by the services (debt 39).
- **Custom roles per customer.** The catalogue exists now; named, reusable
  permission sets per organization do not.
- **Organization-level overrides.** Deliberately out of S2-F8 (debt 34).
- **Denial auditing.** A burst of 403s is a useful signal, currently unrecorded.

### Releases (S3-F4)

- `releases.read` covers `GET /releases`, `/releases/:id`, `/:id/summary` and
  `/:id/traceability`; `releases.manage` covers create, edit and the
  `start`/`release`/`archive` transitions.
- Attaching a run to a release is a run edit (`testruns.manage`); the release
  must be open and in the same project. A release of a hidden project answers
  like a missing one.

## Environments and deployments (S5-F5, S6-F1)

| Action                                                      | Permission                                              |
| ----------------------------------------------------------- | ------------------------------------------------------- |
| List and view environments and deployments                  | `work_items.read`                                       |
| Create, edit, archive, restore or delete an environment     | `work_items.manage`                                     |
| Report, move, edit or roll back a deployment                | `work_items.write`                                      |
| The same in a protected environment (production by default) | `work_items.manage`                                     |
| View a release pipeline (S6-F2)                             | `releases.read` and `work_items.read`                   |
| View and evaluate quality gates (S6-F3)                     | `releases.read`                                         |
| Configure quality gates                                     | `releases.manage`                                       |
| Override failing required gates (reason required)           | `quality_gates.override`                                |
| View release approvals (S6-F4)                              | `releases.read`                                         |
| Configure approval rules                                    | `releases.manage`                                       |
| Approve, reject or request changes (comment to refuse)      | `releases.approve`                                      |
| Revoke one's own decision / anyone's                        | `releases.approve` / `releases.manage`                  |
| Roll an environment back (S6-F5; reason required)           | `work_items.write` (`work_items.manage` when protected) |
| Emergency rollback (skips gates and approvals)              | `releases.emergency_rollback`                           |
| View rollback history                                       | `work_items.read`                                       |

## Test plans (S7-F1)

| Action                                                 | Permission        |
| ------------------------------------------------------ | ----------------- |
| List and view plans, progress and coverage             | `testruns.read`   |
| Create, edit, refresh the scope, attach or detach runs | `testruns.create` |
| Start, complete, cancel or archive a plan              | `testruns.manage` |

## Test cycles (S7-F2)

| Action                                        | Permission        |
| --------------------------------------------- | ----------------- |
| List and view cycles and their progress       | `testruns.read`   |
| Create and edit cycles, attach or detach runs | `testruns.create` |
| Start, complete, cancel or archive a cycle    | `testruns.manage` |

## Parameterized test cases (S7-F3)

| Action                                 | Permission             |
| -------------------------------------- | ---------------------- |
| View parameters and dataset            | `test_design.read`     |
| Replace parameters and dataset         | `test_design.write`    |
| Import a dataset from CSV              | `test_design.import`   |
| Export a dataset as CSV                | `data.export`          |
| Execute dataset rows and filter by row | `testruns.*` (as runs) |

## Test case versions (S7-F4)

| Action                                | Permission          |
| ------------------------------------- | ------------------- |
| List versions, view one, diff two     | `test_design.read`  |
| Edit content (creates a version)      | `test_design.write` |
| Restore an older version as a new one | `test_design.write` |

## Exploratory sessions (S7-F5)

| Action                                                               | Permission         |
| -------------------------------------------------------------------- | ------------------ |
| List and view sessions, findings, timeline and metrics               | `testruns.read`    |
| Create, edit, start, pause, resume, complete; notes, findings, links | `testruns.execute` |
| Cancel or archive a session                                          | `testruns.manage`  |
| Turn a finding into a new defect                                     | `defects.create`   |

## Flaky tests (S7-F6)

| Action                                                          | Permission          |
| --------------------------------------------------------------- | ------------------- |
| List cases by stability, view metrics, history and mark history | `testruns.read`     |
| Confirm, dismiss or clear a flaky mark                          | `test_design.write` |

## QA metrics (S7-F7)

| Action                                                            | Permission       |
| ----------------------------------------------------------------- | ---------------- |
| View the QA metrics dashboard of a project (`GET .../qa-metrics`) | `analytics.read` |

The dashboard reuses the plan and cycle progress services, which check the
route permission of the current request (`analytics.read`), so a member with
`analytics.read` but without `testruns.read` still sees the aggregates (never
the individual cases or results).

## Release readiness (S7-F8)

| Action                                                                 | Permission       |
| ---------------------------------------------------------------------- | ---------------- |
| View the readiness report of a release (`GET /releases/:id/readiness`) | `analytics.read` |
| Printable report (`/print/releases/:id/readiness`, same API call)      | `analytics.read` |

The project is resolved from the release. Readiness reads coverage through
the coverage gap service (S7-F11 debt fix) and review state through the
review policy, so it needs no extra permission; a release of another
organization or a hidden project answers 404, a project-level revoke 403.

## Risk-based testing (S7-F9)

| Action                                                                    | Permission         |
| ------------------------------------------------------------------------- | ------------------ |
| View risk scores, the ranking, summary and plan/cycle risk (`GET /risk…`) | `analytics.read`   |
| Set impact, probability, manual level and rationale (`PUT /risk/…`)       | `risk.manage`      |
| View the project risk configuration, history and trend                    | `analytics.read`   |
| Change the project risk configuration (`PUT /risk/settings`)              | `risk.manage`      |
| List test cases linked directly to a work item                            | `work_items.read`  |
| Link or unlink a test case to a work item                                 | `work_items.write` |

Every route resolves the project from the entity, plan or cycle; another
organization or a hidden project answers 404, a project-level revoke 403.

## Coverage gap detection (S7-F11)

| Action                                                                  | Permission       |
| ----------------------------------------------------------------------- | ---------------- |
| List the coverage gaps of a project (`GET /projects/:id/coverage-gaps`) | `analytics.read` |
| View the coverage gap settings (`GET …/coverage-gaps/settings`)         | `analytics.read` |
| Change the coverage gap settings (`PUT …/coverage-gaps/settings`)       | `risk.manage`    |
| List acceptance history (`GET …/coverage-gaps/acceptances`)             | `analytics.read` |
| Accept a known gap (`POST …/coverage-gaps/acceptances`)                 | `risk.manage`    |
| Revoke an acceptance (`DELETE …/coverage-gaps/acceptances/:id`)         | `risk.manage`    |

Another organization or a hidden project answers 404, a project-level revoke 403. A release, plan, cycle or environment filter of another project answers 404.

## Incremental projections (S8-F1)

| Action                                                                | Permission       |
| --------------------------------------------------------------------- | ---------------- |
| View the stored projections of a project (`GET …/projections/status`) | `analytics.read` |

There is no write API: projections are stored by the reads and the worker.
Coverage gaps, risk, flaky and readiness keep their own permissions whether
they are served live or from a projection. Another organization or a hidden
project answers 404.

## Historical snapshots & trends (S8-F2)

| Action                                                                           | Permission        |
| -------------------------------------------------------------------------------- | ----------------- |
| List and view readiness snapshots (`GET /releases/:id/readiness/snapshots…`)     | `analytics.read`  |
| Printable frozen snapshot (`/print/releases/:id/readiness?snapshot=…`)           | `analytics.read`  |
| Capture a snapshot of an open release (`POST /releases/:id/readiness/snapshots`) | `releases.manage` |
| Publish a release (`POST /releases/:id/release`, captures its snapshot)          | `releases.manage` |
| Coverage gap trend (`GET /projects/:id/coverage-gaps/trend`)                     | `analytics.read`  |
| Coverage gap history (`GET /projects/:id/coverage-gaps/:gapId/history`)          | `analytics.read`  |
| Quality trend (`GET /projects/:id/quality-trend`)                                | `analytics.read`  |

There is no API to edit or delete history: snapshots, gap events, quality
points and risk rows are append-only for the app role. Snapshot capture and
gap acceptance, revocation and expiry are audited. Another organization or a
hidden project answers 404.

## Project quality configuration (S8-F3)

| Action                                                                   | Permission        |
| ------------------------------------------------------------------------ | ----------------- |
| View the configuration (`GET /projects/:id/quality-settings`)            | `analytics.read`  |
| Change it (`PUT /projects/:id/quality-settings`, 409 on a stale version) | `risk.manage`     |
| Mark a plan or cycle as required for readiness (`readinessRequired`)     | `testruns.create` |

Every change is audited with the version and the before/after configuration.
Another organization or a hidden project answers 404, a project-level revoke 403. A gate environment of another project is rejected (400). The app role
cannot delete the row.

## Organization analytics (S8-F4)

| Action                                                         | Permission                       |
| -------------------------------------------------------------- | -------------------------------- |
| View the portfolio (`GET /dashboard/organization/portfolio`)   | `analytics.read` per project     |
| Export it (`GET /dashboard/organization/portfolio/export.csv`) | `analytics.read` + `data.export` |

The portfolio lists only the projects where the member holds
`analytics.read` (organization role, project grant and overrides); belonging
to the organization is not enough. The CSV additionally drops every project
where `data.export` is revoked. A hidden or foreign `projectId` filter answers
404, a visible project without the permission 403. Totals, releases and
trends are computed only from the visible rows.

## Test case review & approval (S7-F10)

| Action                                                        | Permission            |
| ------------------------------------------------------------- | --------------------- |
| View the review state, rounds, decisions and comments         | `test_design.read`    |
| List reviewer candidates                                      | `test_design.submit`  |
| Submit, re-submit, withdraw a review; change its reviewers    | `test_design.submit`  |
| Comment on the open review                                    | `test_design.review`  |
| Be a reviewer; approve or request changes                     | `test_design.approve` |
| Edit content (creates a version and invalidates the approval) | `test_design.write`   |

Separation of duties is enforced by the API on top of the permissions: the
submitter and the author of the submitted version can never be reviewers, and
only an assigned, active reviewer may decide. A reviewer must hold
`test_design.approve` in that project; a member of another project or tenant
is rejected (400). A hidden or foreign case answers 404.

Review policy (S7-F10 debt):

| Action                                                            | Permission           |
| ----------------------------------------------------------------- | -------------------- |
| View the project review policy (`GET /test-case-review-settings`) | `test_design.read`   |
| Change it (`PUT /test-case-review-settings`)                      | `test_design.manage` |

The self-approval policy has a single value, `forbidden`; no role bypasses it.
With `reviewRequired`, plan, cycle and plan-run actions keep their own
permissions and additionally refuse unapproved cases (409
`TEST_CASE_NOT_APPROVED`).

## Per-project QA configuration (Stage 7)

| Setting                                                  | Read               | Change               | Audited                |
| -------------------------------------------------------- | ------------------ | -------------------- | ---------------------- |
| Risk configuration (`/risk/settings`)                    | `analytics.read`   | `risk.manage`        | yes, before and after  |
| Review policy (`/test-case-review-settings`)             | `test_design.read` | `test_design.manage` | yes, before and after  |
| Coverage gap settings (`…/coverage-gaps/settings`)       | `analytics.read`   | `risk.manage`        | yes, before and after  |
| Coverage gap acceptances (`…/coverage-gaps/acceptances`) | `analytics.read`   | `risk.manage`        | yes, create and revoke |
| Quality configuration (`/projects/:id/quality-settings`) | `analytics.read`   | `risk.manage`        | yes, before and after  |

A project without a settings row uses the documented defaults, which keep the
behaviour from before each setting existed. The app role cannot delete
settings or acceptance rows.
