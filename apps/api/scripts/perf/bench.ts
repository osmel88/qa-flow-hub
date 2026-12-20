/**
 * API benchmark (S8-F6). Measures latency percentiles of the heavy endpoints
 * against a running API pointed at the performance database.
 *
 *   BENCH_API_URL=http://localhost:3100/api/v1 \
 *   BENCH_METRICS_URL=http://localhost:3100/metrics BENCH_METRICS_TOKEN=... \
 *   PERF_DATABASE_URL=postgresql://qaflow:...@localhost:5432/qa_flow_hub_perf \
 *     npm run perf:bench -w @qa-flow-hub/api
 *
 * For every endpoint: BENCH_WARMUP unmeasured requests, then BENCH_ITERATIONS
 * sequential requests (p50/p95/p99 by nearest rank), then the same number with
 * BENCH_CONCURRENCY requests in flight (throughput). With the metrics URL it
 * also reads `db_queries_total` around one request to report how many SQL
 * statements the endpoint ran — exact only while nothing else (workers,
 * other clients) queries the database, which is why the runbook stops the
 * workers' writes first. The report goes to stdout and, as JSON, to
 * BENCH_OUTPUT when set.
 */
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import {
  PERF_MAIN_PROJECT_KEY,
  PERF_ORG_SLUG,
  PERF_OWNER_EMAIL,
  PERF_PASSWORD,
  PERF_TESTER_EMAIL,
  loadDotEnvWithoutOverriding,
  perfTarget,
} from './perf-env';

interface Endpoint {
  name: string;
  group: 'project' | 'organization' | 'list';
  path: string;
  as?: 'tester';
}

export interface EndpointResult {
  name: string;
  group: Endpoint['group'];
  path: string;
  iterations: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  throughputRps: number;
  queries: number | null;
  bytes: number;
  targetMs: number;
  pass: boolean;
}

export const TARGET_MS: Record<Endpoint['group'], number> = {
  project: 500,
  list: 500,
  organization: 800,
};

/** Nearest-rank percentile of an ascending list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

/** Sum of every `db_queries_total` sample in a Prometheus exposition. */
export function readQueryCounter(exposition: string): number | null {
  const match = /^db_queries_total(?:\{[^}]*\})? (\d+(?:\.\d+)?)$/m.exec(exposition);
  return match === null ? null : Number(match[1]);
}

const API = (process.env['BENCH_API_URL'] ?? 'http://localhost:3100/api/v1').replace(/\/$/, '');
const ITERATIONS = Number(process.env['BENCH_ITERATIONS'] ?? 40);
const WARMUP = Number(process.env['BENCH_WARMUP'] ?? 5);
const CONCURRENCY = Number(process.env['BENCH_CONCURRENCY'] ?? 4);
const ONLY = process.env['BENCH_ONLY']?.split(',').map((name) => name.trim());
const SKIP = process.env['BENCH_SKIP']?.split(',').map((name) => name.trim()) ?? [];

interface Session {
  token: string;
  organizationId: string;
}

async function login(email: string): Promise<Session> {
  const response = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Refresh-Transport': 'body' },
    body: JSON.stringify({ email, password: PERF_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login ${email}: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as {
    accessToken: string;
    organizations: Array<{ id: string; slug: string }>;
  };
  const organization = body.organizations.find((candidate) => candidate.slug === PERF_ORG_SLUG);
  if (organization === undefined) throw new Error(`${email} is not in ${PERF_ORG_SLUG}`);
  return { token: body.accessToken, organizationId: organization.id };
}

async function call(session: Session, path: string): Promise<{ ms: number; bytes: number }> {
  const started = performance.now();
  const response = await fetch(`${API}${path}`, {
    headers: {
      Authorization: `Bearer ${session.token}`,
      'X-Organization-Id': session.organizationId,
    },
  });
  const body = await response.arrayBuffer();
  const ms = performance.now() - started;
  if (!response.ok) {
    throw new Error(`${path}: ${response.status} ${Buffer.from(body).toString().slice(0, 300)}`);
  }
  return { ms, bytes: body.byteLength };
}

async function json<T>(session: Session, path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    headers: {
      Authorization: `Bearer ${session.token}`,
      'X-Organization-Id': session.organizationId,
    },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

type Listed<T> = T[] | { data: T[] };
const items = <T>(listed: Listed<T>): T[] => (Array.isArray(listed) ? listed : listed.data);

async function queriesOf(session: Session, path: string): Promise<number | null> {
  const url = process.env['BENCH_METRICS_URL'];
  if (url === undefined) return null;
  const token = process.env['BENCH_METRICS_TOKEN'];
  const scrape = async (): Promise<number | null> => {
    const response = await fetch(url, {
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    });
    return response.ok ? readQueryCounter(await response.text()) : null;
  };
  const before = await scrape();
  await call(session, path);
  const after = await scrape();
  return before === null || after === null ? null : after - before;
}

async function measure(session: Session, endpoint: Endpoint): Promise<EndpointResult> {
  for (let i = 0; i < WARMUP; i += 1) await call(session, endpoint.path);
  const samples: number[] = [];
  let bytes = 0;
  for (let i = 0; i < ITERATIONS; i += 1) {
    const sample = await call(session, endpoint.path);
    samples.push(sample.ms);
    bytes = sample.bytes;
  }
  samples.sort((a, b) => a - b);

  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < ITERATIONS) {
        next += 1;
        await call(session, endpoint.path);
      }
    }),
  );
  const throughputRps = ITERATIONS / ((performance.now() - started) / 1000);
  const queries = await queriesOf(session, endpoint.path);

  const round = (value: number): number => Math.round(value * 10) / 10;
  const targetMs = TARGET_MS[endpoint.group];
  const p95 = percentile(samples, 95);
  return {
    name: endpoint.name,
    group: endpoint.group,
    path: endpoint.path,
    iterations: ITERATIONS,
    p50: round(percentile(samples, 50)),
    p95: round(p95),
    p99: round(percentile(samples, 99)),
    max: round(samples[samples.length - 1] ?? Number.NaN),
    throughputRps: round(throughputRps),
    queries,
    bytes,
    targetMs,
    pass: p95 <= targetMs,
  };
}

async function datasetSize(): Promise<Record<string, number> | null> {
  if (process.env['PERF_DATABASE_URL'] === undefined) return null;
  const prisma = new PrismaClient({ datasources: { db: { url: perfTarget().url } } });
  try {
    const [row] = await prisma.$queryRaw<Array<Record<string, bigint>>>`
      SELECT
        (SELECT count(*) FROM "organizations") AS organizations,
        (SELECT count(*) FROM "projects") AS projects,
        (SELECT count(*) FROM "test_cases") AS test_cases,
        (SELECT count(*) FROM "test_results") AS test_results,
        (SELECT count(*) FROM "test_run_cases") AS test_run_cases,
        (SELECT count(*) FROM "requirements") AS requirements,
        (SELECT count(*) FROM "work_items") AS work_items,
        (SELECT count(*) FROM "defects") AS defects,
        (SELECT count(*) FROM "releases") AS releases,
        (SELECT count(*) FROM "test_plans") AS test_plans,
        (SELECT count(*) FROM "test_cycles") AS test_cycles,
        (SELECT count(*) FROM "risk_assessments") AS risk_assessments,
        (SELECT count(*) FROM "coverage_gap_events") AS coverage_gap_events,
        (SELECT count(*) FROM "project_quality_points") AS quality_points,
        (SELECT count(*) FROM "release_readiness_snapshots") AS readiness_snapshots,
        (SELECT count(*) FROM "projections") AS projections,
        (SELECT count(*) FROM "notifications") AS notifications
    `;
    return Object.fromEntries(
      Object.entries(row ?? {}).map(([key, value]) => [key, Number(value)]),
    );
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  loadDotEnvWithoutOverriding();
  const owner = await login(PERF_OWNER_EMAIL);
  const tester = await login(PERF_TESTER_EMAIL);

  const projects = items(
    await json<Listed<{ id: string; key: string }>>(owner, '/projects?pageSize=100'),
  );
  const main = projects.find((project) => project.key === PERF_MAIN_PROJECT_KEY);
  if (main === undefined) throw new Error('Run npm run perf:seed first: no PERF project');
  const p = encodeURIComponent(main.id);
  const releases = items(
    await json<Listed<{ id: string; status: string }>>(
      owner,
      `/releases?projectId=${p}&pageSize=50`,
    ),
  );
  const release = releases.find((candidate) => candidate.status === 'in_progress') ?? releases[0];
  const runs = items(
    await json<Listed<{ id: string }>>(owner, `/test-runs?projectId=${p}&pageSize=1`),
  );
  const cases = items(
    await json<Listed<{ id: string }>>(owner, `/test-cases?projectId=${p}&pageSize=1`),
  );
  if (release === undefined || runs[0] === undefined || cases[0] === undefined) {
    throw new Error('The PERF project has no release, run or test case');
  }
  const r = encodeURIComponent(release.id);
  const run = encodeURIComponent(runs[0].id);
  const testCase = encodeURIComponent(cases[0].id);

  const endpoints: Endpoint[] = [
    { name: 'QA metrics', group: 'project', path: `/projects/${p}/qa-metrics` },
    { name: 'Coverage gaps', group: 'project', path: `/projects/${p}/coverage-gaps` },
    { name: 'Coverage gap trend', group: 'project', path: `/projects/${p}/coverage-gaps/trend` },
    { name: 'Quality trend', group: 'project', path: `/projects/${p}/quality-trend` },
    { name: 'Risk ranking', group: 'project', path: `/risk?projectId=${p}` },
    { name: 'Risk summary', group: 'project', path: `/risk/summary?projectId=${p}` },
    { name: 'Flaky tests', group: 'project', path: `/flaky-tests?projectId=${p}` },
    { name: 'Release readiness', group: 'project', path: `/releases/${r}/readiness` },
    { name: 'Project dashboard', group: 'project', path: `/projects/${p}/dashboard/summary` },
    { name: 'Test cases list', group: 'list', path: `/test-cases?projectId=${p}&pageSize=50` },
    { name: 'Test case detail', group: 'list', path: `/test-cases/${testCase}` },
    { name: 'Test runs list', group: 'list', path: `/test-runs?projectId=${p}&pageSize=50` },
    { name: 'Test run detail', group: 'list', path: `/test-runs/${run}` },
    { name: 'Test run cases', group: 'list', path: `/test-runs/${run}/cases?pageSize=50` },
    { name: 'Notifications', group: 'list', path: '/notifications?pageSize=50' },
    {
      name: 'Organization analytics (owner)',
      group: 'organization',
      path: '/dashboard/organization/portfolio',
    },
    {
      name: 'Organization analytics (partial access)',
      group: 'organization',
      path: '/dashboard/organization/portfolio',
      as: 'tester',
    },
    {
      name: 'Organization analytics CSV',
      group: 'organization',
      path: '/dashboard/organization/portfolio/export.csv',
    },
    {
      name: 'Organization dashboard (legacy)',
      group: 'organization',
      path: '/dashboard/organization',
    },
  ];

  const results: EndpointResult[] = [];
  for (const endpoint of endpoints) {
    if (ONLY !== undefined && !ONLY.some((name) => endpoint.name.startsWith(name))) continue;
    if (SKIP.some((name) => endpoint.name.startsWith(name))) continue;
    const result = await measure(endpoint.as === 'tester' ? tester : owner, endpoint);
    results.push(result);
    console.log(
      `${result.pass ? 'PASS' : 'FAIL'}  ${result.name.padEnd(42)} p50 ${result.p50}  p95 ${result.p95}  p99 ${result.p99}  ` +
        `rps ${result.throughputRps}  queries ${result.queries ?? '-'}  ${Math.round(result.bytes / 1024)} KiB`,
    );
  }

  const dataset = await datasetSize();
  const report = {
    at: new Date().toISOString(),
    api: API,
    iterations: ITERATIONS,
    warmup: WARMUP,
    concurrency: CONCURRENCY,
    dataset,
    results,
  };
  if (dataset !== null) console.log(`Dataset: ${JSON.stringify(dataset)}`);
  const output = process.env['BENCH_OUTPUT'];
  if (output !== undefined) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  if (results.some((result) => !result.pass)) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
