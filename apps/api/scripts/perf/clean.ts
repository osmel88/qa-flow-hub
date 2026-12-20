/**
 * Drops the performance database (S8-F6). Refuses any name not ending in
 * `_perf`; see perf-env.ts.
 *
 *   PERF_DATABASE_URL=postgresql://qaflow:...@localhost:5432/qa_flow_hub_perf \
 *     npm run perf:clean -w @qa-flow-hub/api
 */
import { PrismaClient } from '@prisma/client';
import { loadDotEnvWithoutOverriding, perfTarget } from './perf-env';

async function main(): Promise<void> {
  loadDotEnvWithoutOverriding();
  const target = perfTarget();
  const server = new PrismaClient({ datasources: { db: { url: target.serverUrl } } });
  try {
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${target.database}" WITH (FORCE)`);
    console.log(`Dropped ${target.database}`);
  } finally {
    await server.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
