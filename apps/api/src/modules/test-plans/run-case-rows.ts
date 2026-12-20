import { TestResultStatus } from '@prisma/client';
import { PrismaTransaction } from '../../database/prisma.service';

export interface RunCaseRow {
  testRunId: string;
  testCaseId: string;
  status: TestResultStatus;
  run: { id: string; name: string };
  executedAt: Date | null;
}

/**
 * Cases of live (not aborted, not deleted) runs with the time of their latest
 * result. One query for any number of runs, aggregating the results of those
 * runs once and returning one JSON document (decoding ~50k rows through the
 * query engine was slower than the query); the previous nested Prisma read
 * loaded every result of every run case to keep one per case (S8-F6).
 */
export async function liveRunCaseRows(
  tx: PrismaTransaction,
  organizationId: string,
  runIds: readonly string[],
): Promise<RunCaseRow[]> {
  if (runIds.length === 0) return [];
  const ids = [...runIds];
  const [runs, [result]] = [
    await tx.testRun.findMany({
      where: { id: { in: ids }, organizationId },
      select: { id: true, name: true },
    }),
    await tx.$queryRaw<Array<{ rows: string }>>`
      SELECT COALESCE(json_agg(json_build_array(
               rc."testRunId", rc."testCaseId", rc."latestStatus",
               floor(extract(epoch FROM latest."executedAt") * 1000)::bigint
             )), '[]')::text AS "rows"
      FROM "test_run_cases" rc
      JOIN "test_runs" r ON r."id" = rc."testRunId"
      LEFT JOIN (
        SELECT t."testRunCaseId", max(t."executedAt") AS "executedAt"
        FROM "test_results" t
        WHERE t."organizationId" = ${organizationId} AND t."testRunId" = ANY(${ids}::text[])
        GROUP BY t."testRunCaseId"
      ) latest ON latest."testRunCaseId" = rc."id"
      WHERE rc."organizationId" = ${organizationId}
        AND rc."testRunId" = ANY(${ids}::text[])
        AND r."deletedAt" IS NULL AND r."status" <> 'aborted'`,
  ];
  const names = new Map(runs.map((run) => [run.id, run.name]));
  const order = new Map(ids.map((id, index) => [id, index]));
  const rows = JSON.parse(result?.rows ?? '[]') as Array<
    [string, string, TestResultStatus, number | null]
  >;
  // Sorting here, in the caller's run order, is cheaper than in the aggregate.
  rows.sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0));
  return rows.map(([testRunId, testCaseId, status, executedAt]) => ({
    testRunId,
    testCaseId,
    status,
    run: { id: testRunId, name: names.get(testRunId) ?? '' },
    executedAt: executedAt === null ? null : new Date(executedAt),
  }));
}

/** Rows per test case, so building progress is linear instead of scope x rows. */
export function rowsByCase<T extends { testCaseId: string }>(rows: readonly T[]): Map<string, T[]> {
  return groupBy(rows, (row) => row.testCaseId);
}

export function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [row]);
    else list.push(row);
  }
  return groups;
}
