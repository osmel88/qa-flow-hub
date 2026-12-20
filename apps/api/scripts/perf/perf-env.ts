/**
 * Where the performance tooling points, and the guard that keeps it away from
 * any database that is not a throwaway benchmark database.
 *
 * `PERF_DATABASE_URL` is an OWNER connection string (the tooling creates and
 * drops the database and bypasses Row Level Security to bulk-insert), and its
 * database name must end in `_perf`. Nothing here ever reads
 * `DATABASE_MIGRATION_URL`, so a forgotten variable cannot aim the seed or the
 * clean-up at the development, staging or production database.
 */
export interface PerfTarget {
  /** Owner URL of the benchmark database, without Prisma's `?schema=`. */
  url: string;
  /** Owner URL of the `postgres` maintenance database on the same server. */
  serverUrl: string;
  database: string;
}

export function perfTarget(): PerfTarget {
  const raw = process.env['PERF_DATABASE_URL'];
  if (raw === undefined || raw === '') {
    throw new Error(
      'PERF_DATABASE_URL is required, e.g. postgresql://qaflow:...@localhost:5432/qa_flow_hub_perf',
    );
  }
  const url = raw.split('?')[0] ?? raw;
  const slash = url.lastIndexOf('/');
  const database = url.slice(slash + 1);
  if (!/^[a-z0-9_]+_perf$/.test(database)) {
    throw new Error(
      `Refusing to use database "${database}": the performance database name must end in "_perf"`,
    );
  }
  return { url, serverUrl: `${url.slice(0, slash)}/postgres`, database };
}

/** Loads `.env` for convenience without letting it override the shell. */
export function loadDotEnvWithoutOverriding(): void {
  const fromEnvironment = { ...process.env };
  try {
    process.loadEnvFile();
  } catch {
    return;
  }
  Object.assign(process.env, fromEnvironment);
}

/** The login every benchmark uses; the dataset is local and fictional. */
export const PERF_PASSWORD = 'PerfPassword123!';
export const PERF_OWNER_EMAIL = 'perf-owner@perf.test';
export const PERF_TESTER_EMAIL = 'perf-tester@perf.test';
export const PERF_ORG_SLUG = 'perf-org';
export const PERF_MAIN_PROJECT_KEY = 'PERF';
