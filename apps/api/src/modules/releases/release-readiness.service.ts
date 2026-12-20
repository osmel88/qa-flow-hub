import { Injectable } from '@nestjs/common';
import {
  COVERAGE_GAP_TYPES,
  CoverageGapView,
  DEFECT_SEVERITIES,
  DefectSeverity,
  GATE_CRITICAL_SEVERITIES,
  GATE_HIGH_SEVERITIES,
  INCOMPLETE_SESSION_STATUSES,
  ReadinessCoverageGap,
  ReadinessFacts,
  ReadinessLink,
  ReadinessProgressRow,
  ReleaseReadinessView,
  TEST_RESULT_STATUSES,
  decideReadiness,
  executionKpis,
  sampledRates,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { NotFoundError } from '../../errors';
import { CoverageGapsService } from '../coverage-gaps/coverage-gaps.service';
import { FlakyService } from '../flaky/flaky.service';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { RiskService } from '../risk/risk.service';
import { TestCaseReviewPolicyService } from '../test-design/test-case-review-policy.service';
import { TestCyclesService } from '../test-plans/test-cycles.service';
import { TestPlansService } from '../test-plans/test-plans.service';
import { QualityGatesService } from './quality-gates.service';
import { ReleaseReadinessRepository } from './release-readiness.repository';
import { ReleasesRepository } from './releases.repository';
import { ReleasesService } from './releases.service';

const RISKY_FLAKY = ['flaky', 'suspect', 'failing'] as const;
const RISK_UNCOVERED = new Set<string>(['high_risk_uncovered', 'critical_risk_uncovered']);
const RISK_NOT_EXECUTED = new Set<string>(['high_risk_not_executed', 'critical_risk_not_executed']);
const UNCOVERED = new Set<string>(['requirement_uncovered', ...RISK_UNCOVERED]);
const NOT_EXECUTED = new Set<string>(['covered_not_executed', ...RISK_NOT_EXECUTED]);

/** A coverage gap as readiness carries it: code, entity, reason, priority, acceptance. */
function readinessGap(gap: CoverageGapView): ReadinessCoverageGap {
  const active = gap.acceptance?.status === 'active' ? gap.acceptance : null;
  return {
    link: {
      kind: gap.entityType,
      id: gap.entity.id,
      label: `${gap.entity.key}: ${gap.entity.title}`,
      gap: {
        id: gap.id,
        type: gap.type,
        severity: gap.severity,
        reason: gap.reason.code,
        riskLevel: gap.risk?.level ?? null,
        priority: gap.risk?.priority ?? null,
        acceptance:
          active === null
            ? null
            : {
                justification: active.justification,
                acceptedBy: active.acceptedBy?.name ?? null,
                acceptedAt: active.acceptedAt,
                expiresAt: active.expiresAt,
              },
      },
    },
  };
}
const includes = (list: readonly string[], value: string) => list.includes(value);

/**
 * Release readiness report (S7-F8). It only composes the existing sources —
 * release summary and traceability, quality gates, plan/cycle progress, flaky
 * detection — and derives the decision with `decideReadiness()` on every read.
 */
@Injectable()
export class ReleaseReadinessService {
  constructor(
    private readonly releases: ReleasesService,
    private readonly releaseRows: ReleasesRepository,
    private readonly gates: QualityGatesService,
    private readonly plans: TestPlansService,
    private readonly cycles: TestCyclesService,
    private readonly flaky: FlakyService,
    private readonly risk: RiskService,
    private readonly reviewPolicy: TestCaseReviewPolicyService,
    private readonly coverageGaps: CoverageGapsService,
    private readonly readiness: ReleaseReadinessRepository,
    private readonly prisma: PrismaService,
    private readonly quality: QualitySettingsService,
  ) {}

  async get(releaseId: string): Promise<ReleaseReadinessView> {
    // 404 for another tenant or project, 403 when the project revokes the route permission.
    const release = await this.releases.get(releaseId);
    const summary = await this.releases.summary(releaseId);
    const trace = await this.releases.traceability(releaseId);
    // Project quality settings (S8-F3): thresholds, rule severities, gate environment.
    const quality = await this.quality.inForce(release.projectId);
    const settings = quality.config.readiness;
    const gate = await this.quality.gateEnvironment(release.projectId, quality.config);
    const gates = await this.gates.evaluate(
      releaseId,
      gate.environment === null ? {} : { environmentId: gate.environment.id },
    );
    const data = await this.prisma.runInTransaction(async (tx) => ({
      project: await this.readiness.project(release.projectId, tx),
      defects: await this.releaseRows.blockingDefects(releaseId, DEFECT_SEVERITIES, tx),
      cases: await this.releaseRows.caseStatuses(releaseId, tx),
      plans: await this.readiness.plans(release.projectId, releaseId, tx),
      cycles: await this.readiness.cycles(release.projectId, releaseId, tx),
      sessions: await this.readiness.sessions(release.projectId, releaseId, tx),
    }));
    if (data.project === null) {
      throw new NotFoundError('Release');
    }

    const planProgress = await this.plans.progressSummaries(data.plans.map((plan) => plan.id));
    const plans: ReadinessProgressRow[] = data.plans.flatMap(({ id, readinessRequired }) => {
      const progress = planProgress.get(id);
      return progress === undefined
        ? []
        : [
            {
              ...progress.plan,
              readinessRequired,
              completion: progress.completion,
              passRate: progress.passRate,
            },
          ];
    });
    const cycleProgress = await this.cycles.progressSummaries(data.cycles.map((cycle) => cycle.id));
    const cycles: ReadinessProgressRow[] = data.cycles.flatMap(({ id, readinessRequired }) => {
      const progress = cycleProgress.get(id);
      return progress === undefined
        ? []
        : [
            {
              ...progress.cycle,
              readinessRequired,
              completion: progress.completion,
              passRate: progress.passRate,
            },
          ];
    });

    const counts = Object.fromEntries(
      TEST_RESULT_STATUSES.map((status) => [status, summary.cases[status]]),
    ) as Record<(typeof TEST_RESULT_STATUSES)[number], number>;
    const kpis = executionKpis(counts);
    const rates = sampledRates(kpis, settings.minVerdicts);

    const defectLink = (d: { id: string; key: string; title: string }): ReadinessLink => ({
      kind: 'defect',
      id: d.id,
      label: `${d.key}: ${d.title}`,
    });
    const bySeverity = Object.fromEntries(DEFECT_SEVERITIES.map((s) => [s, 0])) as Record<
      DefectSeverity,
      number
    >;
    for (const defect of data.defects) bySeverity[defect.severity] += 1;
    const critical = data.defects
      .filter((d) => includes(GATE_CRITICAL_SEVERITIES, d.severity))
      .map(defectLink);
    const high = data.defects
      .filter((d) => includes(GATE_HIGH_SEVERITIES, d.severity))
      .map(defectLink);
    const reopened = data.defects.filter((d) => d.status === 'reopened').map(defectLink);

    // Coverage comes only from the coverage gaps of the release scope (S7-F11 debt).
    const gaps = await this.coverageGaps.forRelease(release.projectId, releaseId);
    const coverage = gaps.map(readinessGap);
    const requirementGaps = gaps.filter((g) => g.entityType === 'requirement');
    const uncoveredReqs = requirementGaps.filter((g) => UNCOVERED.has(g.type)).length;
    const notExecutedReqs = requirementGaps.filter((g) => NOT_EXECUTED.has(g.type)).length;
    const failingReqs = requirementGaps.filter((g) => g.type === 'coverage_failing').length;

    const flakyViews = await this.flaky.views(
      release.projectId,
      data.cases.map((c) => c.testCaseId),
    );
    const risky = flakyViews
      .filter((v) => includes(RISKY_FLAKY, v.status))
      .map((v) => ({
        kind: 'test_case' as const,
        id: v.testCase.id,
        label: `${v.testCase.key}: ${v.testCase.title}`,
        status: v.status,
      }));

    const findings = data.sessions.flatMap((s) => s.findings);
    const incompleteSessions = data.sessions
      .filter((s) => includes(INCOMPLETE_SESSION_STATUSES, s.status))
      .map((s) => ({ kind: 'exploratory_session' as const, id: s.id, label: s.title }));
    const openFindings = findings
      .filter((f) => f.kind === 'bug' && f.defectId === null)
      .map((f) => ({ kind: 'exploratory_finding' as const, id: f.id, label: f.title }));

    const gateRows = gates.gates.map((e) => ({
      id: e.gate.id,
      name: e.gate.name,
      required: e.gate.required,
      result: e.result,
    }));

    const risk = await this.risk.releaseFacts(
      release.projectId,
      releaseId,
      trace.rows.map((row) => row.requirementId),
      data.cases,
    );
    const { reviewRequired } = await this.reviewPolicy.policy(release.projectId);

    const facts: ReadinessFacts = {
      gates: gateRows,
      gateEnvironmentUnavailable: gate.unavailable,
      execution: {
        verdicts: kpis.verdicts,
        pending: kpis.pending,
        failed: counts.failed,
        blocked: counts.blocked,
        failedRate: rates.failedRate,
      },
      defects: { critical, high, reopened },
      cycles,
      plans,
      coverage,
      flaky: risky,
      exploratory: { incomplete: incompleteSessions, openFindings },
      ...(reviewRequired
        ? {
            review: {
              notApproved: risk.review.notApproved,
              highRiskNotApproved: risk.review.highRiskNotApproved,
            },
          }
        : {}),
    };
    const outcome = decideReadiness(facts, settings);
    const total = trace.rows.length;

    return {
      release: {
        id: release.id,
        name: release.name,
        version: release.version,
        status: release.status,
      },
      project: data.project,
      ...outcome,
      metrics: {
        qualityGates: {
          required: gates.required,
          gates: gateRows,
          failed: gateRows.filter((g) => g.result === 'failed').length,
          pending: gateRows.filter((g) => g.result === 'pending').length,
        },
        execution: {
          runs: summary.runs.map((r) => ({ id: r.id, name: r.name, status: r.status })),
          kpis,
          rates,
        },
        plans,
        cycles,
        defects: {
          open: data.defects.length,
          bySeverity,
          reopened: reopened.length,
          critical,
          high,
        },
        requirements: {
          total,
          covered: total - uncoveredReqs,
          uncovered: uncoveredReqs,
          coveredNotExecuted: notExecutedReqs,
          failing: failingReqs,
          coverage: total === 0 ? null : Math.round(((total - uncoveredReqs) / total) * 1000) / 10,
        },
        flaky: {
          flaky: flakyViews.filter((v) => v.status === 'flaky').length,
          suspect: flakyViews.filter((v) => v.status === 'suspect').length,
          failing: flakyViews.filter((v) => v.status === 'failing').length,
          confirmed: flakyViews.filter((v) => v.confirmed).length,
          dismissed: flakyViews.filter((v) => v.dismissed).length,
        },
        exploratory: {
          sessions: data.sessions.length,
          incomplete: incompleteSessions.length,
          findings: findings.length,
          openFindings: openFindings.length,
          convertedFindings: findings.filter((f) => f.defectId !== null).length,
        },
        risk: {
          ...risk.metrics,
          uncovered: gaps.filter((g) => RISK_UNCOVERED.has(g.type)).length,
          notExecuted: gaps.filter((g) => RISK_NOT_EXECUTED.has(g.type)).length,
        },
        coverage: {
          gaps: gaps.length,
          byType: Object.fromEntries(
            COVERAGE_GAP_TYPES.map((type) => [type, gaps.filter((g) => g.type === type).length]),
          ) as ReleaseReadinessView['metrics']['coverage']['byType'],
          accepted: gaps.filter((g) => g.acceptance?.status === 'active').length,
        },
        review: reviewRequired
          ? {
              approved: risk.review.approved,
              notApproved: risk.review.notApproved.length,
              highRiskNotApproved: risk.review.highRiskNotApproved.length,
            }
          : null,
      },
      thresholds: { minVerdicts: settings.minVerdicts, maxFailedRate: settings.maxFailedRate },
      configuration: {
        version: quality.version,
        customized: quality.version > 0,
        minVerdicts: settings.minVerdicts,
        maxFailedRate: settings.maxFailedRate,
        gateEnvironment: gate.environment,
        severities: { ...settings.severities },
      },
      computedAt: new Date().toISOString(),
    };
  }
}
