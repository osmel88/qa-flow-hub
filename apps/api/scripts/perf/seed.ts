/**
 * Performance dataset (S8-F6). NOT a development or staging seed.
 *
 *   PERF_DATABASE_URL=postgresql://qaflow:...@localhost:5432/qa_flow_hub_perf \
 *     npm run perf:seed -w @qa-flow-hub/api
 *
 * 1. Creates the `*_perf` database when missing (refuses any other name).
 * 2. Applies every migration to it with `prisma migrate deploy`.
 * 3. Bulk-inserts a deterministic dataset as the owner (Row Level Security
 *    does not apply to the table owner, which is what makes 100 000 rows take
 *    seconds instead of minutes), with fixed sizes:
 *
 *    Organization "Perf Org" (perf-org)
 *      PERF       5 000 test cases (3 steps, version 1), 1 000 requirements,
 *                 500 work items, 8 releases, 10 plans x 500 cases, 20 cycles,
 *                 3 environments, 25 runs x 2 000 run cases = 50 000 results
 *                 (+ retests), 400 defects, 300 risk assessments,
 *                 15 coverage gap acceptances
 *      P01..P50   per project: 100 cases, 30 requirements, 2 runs x 100
 *                 results, 1 release, 5 defects
 *    Organization "Perf Other" (perf-other): 3 small projects, so the
 *    dataset is multi-tenant and a restore can prove isolation survived.
 *
 * Projections, coverage gap events, quality points and readiness snapshots are
 * NOT inserted: they are what the workers derive, so the benchmark runbook
 * starts the API with its workers on and lets them catch up (see
 * docs/performance.md). Re-running the seed drops and recreates the database.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  DefectSeverity,
  DefectStatus,
  OrganizationRole,
  Prisma,
  PrismaClient,
  Priority,
  TestResultStatus,
} from '@prisma/client';
import * as argon2 from 'argon2';
import {
  PERF_MAIN_PROJECT_KEY,
  PERF_ORG_SLUG,
  PERF_OWNER_EMAIL,
  PERF_PASSWORD,
  PERF_TESTER_EMAIL,
  loadDotEnvWithoutOverriding,
  perfTarget,
} from './perf-env';

const DAY = 86_400_000;
const CHUNK = 5_000;

export interface ProjectShape {
  cases: number;
  suites: number;
  requirements: number;
  workItems: number;
  releases: number;
  plans: number;
  casesPerPlan: number;
  runs: number;
  casesPerRun: number;
  defects: number;
  riskAssessments: number;
  acceptances: number;
}

export const MAIN_PROJECT: ProjectShape = {
  cases: 5_000,
  suites: 20,
  requirements: 1_000,
  workItems: 500,
  releases: 8,
  plans: 10,
  casesPerPlan: 500,
  runs: 25,
  casesPerRun: 2_000,
  defects: 400,
  riskAssessments: 300,
  acceptances: 15,
};

export const SMALL_PROJECT: ProjectShape = {
  cases: 100,
  suites: 2,
  requirements: 30,
  workItems: 10,
  releases: 1,
  plans: 1,
  casesPerPlan: 50,
  runs: 2,
  casesPerRun: 100,
  defects: 5,
  riskAssessments: 5,
  acceptances: 0,
};

/** mulberry32: the same dataset on every machine, so results compare. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: () => number, weighted: ReadonlyArray<readonly [T, number]>): T {
  const total = weighted.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return weighted[weighted.length - 1]![0];
}

async function inChunks<T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let start = 0; start < rows.length; start += CHUNK) {
    await insert(rows.slice(start, start + CHUNK));
  }
}

interface Context {
  prisma: PrismaClient;
  random: () => number;
  now: number;
  organizationId: string;
  userIds: string[];
}

export interface SeededCounts {
  testCases: number;
  testResults: number;
  requirements: number;
  workItems: number;
  defects: number;
}

async function seedProject(
  ctx: Context,
  key: string,
  name: string,
  shape: ProjectShape,
): Promise<SeededCounts> {
  const { prisma, random, now, organizationId, userIds } = ctx;
  const user = (): string => userIds[Math.floor(random() * userIds.length)]!;
  const projectId = randomUUID();

  await prisma.project.create({
    data: {
      id: projectId,
      organizationId,
      name,
      key,
      requirementCounter: shape.requirements,
      testCaseCounter: shape.cases,
      defectCounter: shape.defects,
      workItemCounter: shape.workItems,
      createdAt: new Date(now - 120 * DAY),
    },
  });

  const environments = ['development', 'staging', 'production'].map((kind, position) => ({
    id: randomUUID(),
    organizationId,
    projectId,
    name: kind[0]!.toUpperCase() + kind.slice(1),
    kind,
    position,
  }));
  await prisma.environment.createMany({ data: environments });

  // Suites and cases.
  const suites = Array.from({ length: shape.suites }, (_, i) => ({
    id: randomUUID(),
    organizationId,
    projectId,
    name: `Suite ${String(i + 1).padStart(2, '0')}`,
    position: i,
  }));
  await prisma.testSuite.createMany({ data: suites });

  const priorities: ReadonlyArray<readonly [Priority, number]> = [
    ['critical', 5],
    ['high', 20],
    ['medium', 50],
    ['low', 25],
  ];
  const cases = Array.from({ length: shape.cases }, (_, i) => {
    const approved = random() < 0.7;
    return {
      id: randomUUID(),
      organizationId,
      projectId,
      suiteId: suites[i % suites.length]!.id,
      key: `${key}-TC-${i + 1}`,
      title: `Verify behaviour ${i + 1} of ${name}`,
      preconditions: 'Signed in as a tester',
      expectedResult: 'The behaviour matches the specification',
      priority: pick(random, priorities),
      status: random() < 0.92 ? ('active' as const) : ('draft' as const),
      reviewStatus: approved ? ('approved' as const) : ('draft' as const),
      approvedVersion: approved ? 1 : null,
      approvedAt: approved ? new Date(now - 100 * DAY) : null,
      createdById: user(),
      createdAt: new Date(now - 110 * DAY),
    };
  });
  const steps = (caseIndex: number) =>
    [1, 2, 3].map((position) => ({
      position,
      action: `Step ${position} of case ${caseIndex + 1}`,
      expectedResult: `Outcome ${position}`,
      data: null,
    }));
  // Case, steps and version 1 in one transaction per chunk: the deferred
  // `test_cases_version_recorded` trigger then finds the version already there
  // instead of recording one without steps.
  const versionIds = cases.map(() => randomUUID());
  for (let start = 0; start < cases.length; start += 1_000) {
    const chunk = cases.slice(start, start + 1_000);
    await prisma.$transaction([
      prisma.testCase.createMany({ data: chunk }),
      prisma.testStep.createMany({
        data: chunk.flatMap((testCase, offset) =>
          steps(start + offset).map((step) => ({
            id: randomUUID(),
            organizationId,
            testCaseId: testCase.id,
            ...step,
          })),
        ),
      }),
      prisma.testCaseVersion.createMany({
        data: chunk.map((testCase, offset) => ({
          id: versionIds[start + offset]!,
          organizationId,
          projectId,
          testCaseId: testCase.id,
          version: 1,
          title: testCase.title,
          preconditions: testCase.preconditions,
          expectedResult: testCase.expectedResult,
          type: 'functional' as const,
          priority: testCase.priority,
          steps: steps(start + offset),
          authorId: testCase.createdById,
          createdAt: testCase.createdAt,
        })),
      }),
    ]);
  }

  // Requirements: 85 % verified by one to four cases, 15 % uncovered (gaps).
  const requirements = Array.from({ length: shape.requirements }, (_, i) => ({
    id: randomUUID(),
    organizationId,
    projectId,
    key: `${key}-REQ-${i + 1}`,
    title: `Requirement ${i + 1}`,
    priority: pick(random, priorities),
    status: random() < 0.8 ? ('approved' as const) : ('draft' as const),
    createdById: user(),
    createdAt: new Date(now - 115 * DAY),
  }));
  await inChunks(requirements, (chunk) => prisma.requirement.createMany({ data: chunk }));
  const uncovered: string[] = [];
  const links = requirements.flatMap((requirement, i) => {
    if (random() < 0.15) {
      uncovered.push(requirement.id);
      return [];
    }
    const count = 1 + Math.floor(random() * 4);
    return Array.from({ length: count }, (_, k) => ({
      id: randomUUID(),
      organizationId,
      sourceType: 'requirement' as const,
      sourceId: requirement.id,
      targetType: 'test_case' as const,
      targetId: cases[(i * 5 + k) % cases.length]!.id,
      linkType: 'verifies' as const,
    }));
  });
  await inChunks(links, (chunk) =>
    prisma.traceabilityLink.createMany({ data: chunk, skipDuplicates: true }),
  );

  // Releases: the last two are open, the rest released (oldest archived).
  const releases = Array.from({ length: shape.releases }, (_, i) => {
    const open = i >= shape.releases - 2 || shape.releases === 1;
    const status = open
      ? i === shape.releases - 1
        ? ('planned' as const)
        : ('in_progress' as const)
      : i === 0 && shape.releases > 2
        ? ('archived' as const)
        : ('released' as const);
    const target = new Date(now + (i - shape.releases + 2) * 14 * DAY);
    return {
      id: randomUUID(),
      organizationId,
      projectId,
      name: `Release 1.${i}`,
      version: `1.${i}.0`,
      status,
      startDate: new Date(target.getTime() - 14 * DAY),
      targetDate: target,
      releasedAt: open ? null : target,
      archivedAt: status === 'archived' ? target : null,
      createdById: user(),
    };
  });
  await prisma.release.createMany({ data: releases });

  // Work items, linked to requirements and test cases.
  const workItems = Array.from({ length: shape.workItems }, (_, i) => ({
    id: randomUUID(),
    organizationId,
    projectId,
    key: `${key}-${i + 1}`,
    title: `Work item ${i + 1}`,
    type: pick(random, [
      ['story', 60],
      ['task', 25],
      ['bug', 15],
    ] as const),
    status: pick(random, [
      ['backlog', 20],
      ['in_progress', 20],
      ['in_review', 10],
      ['done', 50],
    ] as const),
    releaseId: releases[i % releases.length]!.id,
    rank: i,
    reporterId: user(),
  }));
  await prisma.workItem.createMany({ data: workItems });
  await prisma.requirementWorkItemLink.createMany({
    data: workItems.slice(0, Math.floor(workItems.length * 0.6)).map((workItem, i) => ({
      id: randomUUID(),
      organizationId,
      projectId,
      requirementId: requirements[i % requirements.length]!.id,
      workItemId: workItem.id,
    })),
    skipDuplicates: true,
  });
  await prisma.workItemTestCase.createMany({
    data: workItems.slice(0, Math.floor(workItems.length * 0.8)).map((workItem, i) => ({
      id: randomUUID(),
      organizationId,
      projectId,
      workItemId: workItem.id,
      testCaseId: cases[(i * 7) % cases.length]!.id,
    })),
    skipDuplicates: true,
  });

  // Plans and cycles.
  const plans = Array.from({ length: shape.plans }, (_, i) => ({
    id: randomUUID(),
    organizationId,
    projectId,
    name: `Plan ${i + 1}`,
    status: i < shape.plans - 2 ? 'completed' : 'active',
    releaseId: releases[Math.min(i, releases.length - 1)]!.id,
    ownerId: user(),
  }));
  await prisma.testPlan.createMany({ data: plans });
  await inChunks(
    plans.flatMap((plan, p) =>
      Array.from({ length: Math.min(shape.casesPerPlan, cases.length) }, (_, k) => ({
        planId: plan.id,
        organizationId,
        projectId,
        testCaseId: cases[(p * shape.casesPerPlan + k) % cases.length]!.id,
      })),
    ),
    (chunk) => prisma.testPlanCase.createMany({ data: chunk, skipDuplicates: true }),
  );
  const cycles = plans.flatMap((plan, p) =>
    [0, 1].map((c) => ({
      id: randomUUID(),
      organizationId,
      projectId,
      testPlanId: plan.id,
      name: `${plan.name} / cycle ${c + 1}`,
      status: plan.status === 'completed' ? 'completed' : c === 0 ? 'completed' : 'active',
      environmentId: environments[(p + c) % environments.length]!.id,
      releaseId: plan.releaseId,
      readinessRequired: c === 1,
    })),
  );
  await prisma.testCycle.createMany({ data: cycles });

  // Case behaviour: 2 % flaky (alternating), 3 % failing lately, the rest mostly green.
  const behaviour = cases.map(() =>
    pick(random, [
      ['flaky', 2],
      ['failing', 3],
      ['stable', 95],
    ] as const),
  );

  // Runs: spread over the last 90 days, oldest first.
  let resultCount = 0;
  const failedResults: Array<{ id: string; runId: string; caseId: string }> = [];
  for (let r = 0; r < shape.runs; r += 1) {
    const executedAt = new Date(now - ((shape.runs - r) * 90 * DAY) / shape.runs);
    const cycle = cycles[r % cycles.length]!;
    const runId = randomUUID();
    await prisma.testRun.create({
      data: {
        id: runId,
        organizationId,
        projectId,
        name: `Regression run ${r + 1}`,
        status: r === shape.runs - 1 ? 'in_progress' : 'completed',
        releaseId: cycle.releaseId,
        environmentId: cycle.environmentId,
        startedAt: executedAt,
        completedAt: r === shape.runs - 1 ? null : new Date(executedAt.getTime() + DAY / 4),
        createdById: user(),
        createdAt: executedAt,
      },
    });
    await prisma.testCycleRun.create({
      data: { cycleId: cycle.id, organizationId, projectId, testRunId: runId },
    });

    const runCases: Prisma.TestRunCaseCreateManyInput[] = [];
    const results: Prisma.TestResultCreateManyInput[] = [];
    const size = Math.min(shape.casesPerRun, cases.length);
    for (let k = 0; k < size; k += 1) {
      const index = (r * shape.casesPerRun + k) % cases.length;
      const testCase = cases[index]!;
      const kind = behaviour[index]!;
      let status: TestResultStatus;
      if (kind === 'flaky') status = r % 2 === 0 ? 'passed' : 'failed';
      else if (kind === 'failing') status = r >= shape.runs - 8 ? 'failed' : 'passed';
      else
        status = pick(random, [
          ['passed', 93],
          ['failed', 3],
          ['blocked', 2],
          ['skipped', 2],
        ] as const);
      const runCaseId = randomUUID();
      runCases.push({
        id: runCaseId,
        organizationId,
        testRunId: runId,
        testCaseId: testCase.id,
        caseSnapshot: {
          key: testCase.key,
          title: testCase.title,
          preconditions: testCase.preconditions,
          expectedResult: testCase.expectedResult,
          priority: testCase.priority,
          type: 'functional',
          steps: steps(index),
        },
        caseVersion: 1,
        testCaseVersionId: versionIds[index]!,
        latestStatus: status,
        position: k,
        assignedToId: user(),
        createdAt: executedAt,
      });
      // A retest: the first attempt failed, the second is the verdict.
      if (status === 'passed' && random() < 0.05) {
        results.push({
          id: randomUUID(),
          organizationId,
          testRunId: runId,
          testRunCaseId: runCaseId,
          status: 'failed',
          caseVersion: 1,
          testCaseVersionId: versionIds[index]!,
          executedById: user(),
          executedAt: new Date(executedAt.getTime() + k * 1000),
          elapsedSeconds: 30,
        });
      }
      const resultId = randomUUID();
      results.push({
        id: resultId,
        organizationId,
        testRunId: runId,
        testRunCaseId: runCaseId,
        status,
        caseVersion: 1,
        testCaseVersionId: versionIds[index]!,
        executedById: user(),
        executedAt: new Date(executedAt.getTime() + k * 1000 + 500),
        elapsedSeconds: 45,
      });
      if (status === 'failed') failedResults.push({ id: resultId, runId, caseId: testCase.id });
    }
    await inChunks(runCases, (chunk) => prisma.testRunCase.createMany({ data: chunk }));
    await inChunks(results, (chunk) => prisma.testResult.createMany({ data: chunk }));
    resultCount += results.length;
  }

  // Defects, mostly raised from failed results.
  const severities: ReadonlyArray<readonly [DefectSeverity, number]> = [
    ['blocker', 2],
    ['critical', 8],
    ['major', 30],
    ['minor', 40],
    ['trivial', 20],
  ];
  const statuses: ReadonlyArray<readonly [DefectStatus, number]> = [
    ['open', 40],
    ['in_progress', 15],
    ['resolved', 20],
    ['closed', 25],
  ];
  await prisma.defect.createMany({
    data: Array.from({ length: shape.defects }, (_, i) => {
      const source = failedResults[i % Math.max(failedResults.length, 1)];
      const status = pick(random, statuses);
      return {
        id: randomUUID(),
        organizationId,
        projectId,
        key: `${key}-BUG-${i + 1}`,
        title: `Defect ${i + 1}`,
        severity: pick(random, severities),
        status,
        testResultId: source?.id ?? null,
        testRunId: source?.runId ?? null,
        testCaseId: source?.caseId ?? null,
        reportedById: user(),
        resolvedAt: status === 'resolved' || status === 'closed' ? new Date(now - 5 * DAY) : null,
        closedAt: status === 'closed' ? new Date(now - 3 * DAY) : null,
        createdAt: new Date(now - Math.floor(random() * 90) * DAY),
      };
    }),
  });

  // Risk: scored requirements, a few manually critical (some of them uncovered).
  await prisma.riskAssessment.createMany({
    data: Array.from({ length: Math.min(shape.riskAssessments, requirements.length) }, (_, i) => ({
      id: randomUUID(),
      organizationId,
      projectId,
      entityType: 'requirement',
      entityId: (i < uncovered.length && i % 10 === 0 ? uncovered[i] : requirements[i]!.id)!,
      impact: 1 + Math.floor(random() * 4),
      probability: 1 + Math.floor(random() * 4),
      manualLevel: i % 25 === 0 ? 'critical' : null,
      updatedById: user(),
    })),
    skipDuplicates: true,
  });

  // Accepted gaps: some expire within a week, some later.
  await prisma.coverageGapAcceptance.createMany({
    data: uncovered.slice(-shape.acceptances).map((requirementId, i) => ({
      id: randomUUID(),
      organizationId,
      projectId,
      gapId: `requirement_uncovered:requirement:${requirementId}`,
      gapType: 'requirement_uncovered',
      entityType: 'requirement',
      entityId: requirementId,
      justification: 'Covered by an exploratory charter until automation lands',
      acceptedById: user(),
      acceptedAt: new Date(now - 10 * DAY),
      expiresAt: new Date(now + (i % 3 === 0 ? 5 : 40) * DAY),
    })),
  });

  return {
    testCases: cases.length,
    testResults: resultCount,
    requirements: requirements.length,
    workItems: workItems.length,
    defects: shape.defects,
  };
}

async function createDatabase(serverUrl: string, database: string): Promise<void> {
  const server = new PrismaClient({ datasources: { db: { url: serverUrl } } });
  try {
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await server.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await server.$disconnect();
  }
}

async function main(): Promise<void> {
  loadDotEnvWithoutOverriding();
  const target = perfTarget();
  const started = Date.now();

  console.log(`Recreating ${target.database}`);
  await createDatabase(target.serverUrl, target.database);
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_MIGRATION_URL: target.url },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  console.log(`Migrations applied (${Math.round((Date.now() - started) / 1000)}s)`);

  const prisma = new PrismaClient({ datasources: { db: { url: target.url } } });
  try {
    const passwordHash = await argon2.hash(PERF_PASSWORD, { type: argon2.argon2id });
    const people = [
      [PERF_OWNER_EMAIL, 'Perf Owner', OrganizationRole.organization_owner],
      ['perf-lead@perf.test', 'Perf Lead', OrganizationRole.qa_lead],
      [PERF_TESTER_EMAIL, 'Perf Tester', OrganizationRole.tester],
      ['perf-pm@perf.test', 'Perf Manager', OrganizationRole.project_manager],
    ] as const;
    const users = await Promise.all(
      people.map(([email, fullName]) =>
        prisma.user.create({ data: { email, fullName, passwordHash } }),
      ),
    );
    const organization = await prisma.organization.create({
      data: { name: 'Perf Org', slug: PERF_ORG_SLUG, plan: 'business' },
    });
    await prisma.organizationMember.createMany({
      data: users.map((user, i) => ({
        organizationId: organization.id,
        userId: user.id,
        role: people[i]![2],
      })),
    });

    const ctx: Context = {
      prisma,
      random: prng(20261214),
      now: Date.now(),
      organizationId: organization.id,
      userIds: users.map((user) => user.id),
    };
    const totals: SeededCounts = {
      testCases: 0,
      testResults: 0,
      requirements: 0,
      workItems: 0,
      defects: 0,
    };
    const add = (counts: SeededCounts): void => {
      for (const field of Object.keys(totals) as Array<keyof SeededCounts>) {
        totals[field] += counts[field];
      }
    };

    add(await seedProject(ctx, PERF_MAIN_PROJECT_KEY, 'Performance main', MAIN_PROJECT));
    console.log(`Main project seeded (${Math.round((Date.now() - started) / 1000)}s)`);
    const small: string[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const key = `P${String(i).padStart(2, '0')}`;
      add(await seedProject(ctx, key, `Portfolio ${key}`, SMALL_PROJECT));
      small.push(key);
    }

    // The tester sees the main project and ten of the small ones: a partial
    // portfolio, as in S8-F4.
    const visible = await prisma.project.findMany({
      where: {
        organizationId: organization.id,
        key: { in: [PERF_MAIN_PROJECT_KEY, ...small.slice(0, 10)] },
      },
      select: { id: true },
    });
    await prisma.projectMember.createMany({
      data: visible.map((project) => ({
        organizationId: organization.id,
        projectId: project.id,
        userId: users[2]!.id,
      })),
    });

    const other = await prisma.organization.create({
      data: { name: 'Perf Other', slug: 'perf-other', plan: 'team' },
    });
    const otherOwner = await prisma.user.create({
      data: { email: 'perf-other@perf.test', fullName: 'Other Owner', passwordHash },
    });
    await prisma.organizationMember.create({
      data: {
        organizationId: other.id,
        userId: otherOwner.id,
        role: OrganizationRole.organization_owner,
      },
    });
    const otherCtx: Context = { ...ctx, organizationId: other.id, userIds: [otherOwner.id] };
    for (let i = 1; i <= 3; i += 1) {
      add(await seedProject(otherCtx, `O${i}`, `Other ${i}`, SMALL_PROJECT));
    }

    await prisma.$executeRawUnsafe('ANALYZE');
    console.log(
      `Perf dataset ready in ${Math.round((Date.now() - started) / 1000)}s: ` +
        `2 organizations, 54 projects, ${totals.testCases} test cases, ` +
        `${totals.testResults} test results, ${totals.requirements} requirements, ` +
        `${totals.workItems} work items, ${totals.defects} defects`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
