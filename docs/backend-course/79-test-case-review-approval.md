# 79 — Test case review & approval (S7-F10)

This chapter explains how a test case moves from "someone wrote it" to
"someone else approved this exact version". The rules are in
`docs/stage-7-roadmap.md` § S7-F10; keep it open alongside.

## 1. Two independent states

`TestCase.status` (`draft | active | deprecated`) already said whether a
case is in use. Reusing it for review would have changed the meaning of
existing data and every filter built on it, so review got its own column:

```prisma
reviewStatus    TestCaseReviewStatus @default(draft) // draft | in_review | approved | changes_requested
approvedVersion Int?
approvedAt      DateTime?
```

The default makes the migration safe: every existing case becomes `draft`
without being approved retroactively, and nothing that plans or runs cases
looks at `reviewStatus`. Adding a state is cheap; changing what an old state
means is a data migration.

## 2. Rounds are history, the case column is a cache

Each submission is a row in `test_case_reviews` with the case `version` it
reviews and a round status (`open | approved | changes_requested |
withdrawn | superseded`). Reviewers (`test_case_review_reviewers`) carry their
`decision`, `comment` and `decidedAt`; removing one sets `removedAt` instead
of deleting. Comments (`test_case_review_comments`) are append-only.

The database enforces the history, not just the code:

- a partial unique index allows at most one `open` round per case;
- the app role (`qaflow_app`) has no `DELETE` on rounds and reviewers and no
  `UPDATE`/`DELETE` on comments;
- RLS isolates every table by `organizationId`, like the rest of the schema.

`TestCase.reviewStatus` and `approvedVersion` are derived from the rounds, but
storing them keeps the list filter (`GET /test-cases?reviewStatus=approved`)
a simple indexed `WHERE`.

## 3. The service owns every transition

`TestCaseReviewsService` is the only writer. Each action runs in one
transaction that:

1. loads the case through the tenant-scoped repository (404 if it is
   foreign or hidden) and locks its row (`SELECT … FOR UPDATE`);
2. checks the `version` the user saw — a stale one is a 409, exactly like
   editing (S7-F4);
3. refuses archived cases (409);
4. applies the transition and writes an audit entry.

The round outcome is a pure function in `packages/shared`:

```ts
roundOutcome(['approved', 'pending']); // 'open'
roundOutcome(['approved', 'approved']); // 'approved'
roundOutcome(['approved', 'changes_requested']); // 'changes_requested'
```

Approval is unanimous; one request for changes (which needs a comment)
closes the round immediately so the author can start the rework.

## 4. Separation of duties

Four permissions, four jobs: `test_design.write` edits, `test_design.submit`
submits and manages reviewers, `test_design.review` comments,
`test_design.approve` decides. Testers can comment; QA leads and above can
submit and approve.

Permissions alone cannot stop a QA lead approving their own work, so the
service adds rules the decorator cannot express:

- the submitter and the author of the submitted version cannot be
  reviewers (`versionAuthor()` reads `TestCaseVersion.authorId`);
- a reviewer must be a member of the project with `test_design.approve`
  there — the same `ProjectPermissionsService` check as routes, so
  overrides apply;
- only an assigned, active reviewer can decide, and only once.

Note on `@RequirePermission(a, b)`: it requires **all** listed permissions.
The comments route first listed three and locked testers out; an integration
test caught it.

## 5. Approval belongs to a version

Every operation that creates a content version — `updateCase` (when content
fields change), `replaceSteps`, `replaceParameters` (also used by the CSV
dataset import) and `restoreVersion` — calls
`TestCaseReviewsService.onNewVersion()` inside its own transaction:

- an `open` round becomes `superseded` and the case returns to `draft`;
- an `approved` case returns to `draft`; `approvedVersion` keeps the old
  number, so the API can say `approvalOutdated: true` (version 5, last
  approved 3);
- `changes_requested` stays: editing is the rework.

Administrative edits (tags, status, automation status, section) create no
version and therefore keep the approval. Because the hook runs in the same
transaction as the version write, there is no window where a new version
looks approved.

## 6. Where the state is shown

Plan and cycle progress rows add `review: { status, currentVersion,
approvedVersion }`, loaded in one query for all scoped cases
(`TestPlansRepository.reviewStates()`). The Web shows a badge in Test Cases,
plans and cycles, and a review panel in the case detail. The panel hides
actions the user lacks permission for, but the API is the authority: every
rule above is enforced server-side and covered by
`apps/api/test/test-case-reviews.int-spec.ts`, which runs as `qaflow_app`
so RLS is exercised.

## Exercises

1. Add an "N of M approvals" policy per project. Where does the threshold
   live, and what happens to open rounds when it changes?
2. Make plans optionally refuse unapproved cases. How do you keep existing
   plans (full of `draft` cases) working?
3. Diff versions so that a priority change does not invalidate an approval.
   Which fields are "content" for an approver?
