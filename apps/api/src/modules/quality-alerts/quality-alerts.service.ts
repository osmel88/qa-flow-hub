import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ALERT_LOOKBACK_MS,
  GAP_ALERT_COOLDOWN_MS,
  Permission,
  QUALITY_ALERT_TYPES,
  QualityAlertSettings,
  QualityAlertType,
  ReadinessDecision,
  acceptanceNoticeDue,
  daysOpen,
  isReadinessDegradation,
  qualityAlertDedupeKey,
  reviewIsStale,
  withinGapCooldown,
} from '@qa-flow-hub/shared';
import { AppConfigService } from '../../config/app-config.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { ProjectHistoryRefreshedEvent } from '../../events/domain-events';
import { NotificationsService, Recipient } from '../notifications/notifications.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { QualitySettingsService } from '../quality-settings/quality-settings.service';
import { ReleaseReadinessSnapshotsService } from '../releases/release-readiness-snapshots.service';
import { QualityAlertsRepository } from './quality-alerts.repository';

const DAY_MS = 86_400_000;

export interface AlertTally {
  /** Occurrences found that deserve an alert. */
  detected: number;
  /** Ledger rows written (one per recipient). */
  created: number;
  /** Recipients whose row already existed (dedupe). */
  duplicates: number;
}

export type QualityAlertScanResult = Record<QualityAlertType, AlertTally>;

type Member = Awaited<ReturnType<QualityAlertsRepository['activeMembers']>>[number];
type ProjectRow = NonNullable<Awaited<ReturnType<QualityAlertsRepository['project']>>>;

interface Scan {
  project: ProjectRow;
  organizationId: string;
  now: Date;
  settings: QualityAlertSettings;
  members: () => Promise<Member[]>;
  tally: QualityAlertScanResult;
}

/**
 * Operational quality alerts (S8-F5, ADR 0030). After every committed history
 * pass of a project the scan looks for four kinds of occurrence and hands one
 * plan per recipient to the notification pipeline (ledger, dedupe, skip rules,
 * outbox). Nothing here sends mail, decides readiness or computes gaps: the
 * facts come from the S8-F2 gap events, the readiness snapshots and the
 * review rounds, and the ledger's dedupe key makes a scan idempotent.
 */
@Injectable()
export class QualityAlertsService {
  private readonly logger = new Logger(QualityAlertsService.name);

  constructor(
    private readonly alerts: QualityAlertsRepository,
    private readonly notifications: NotificationsService,
    private readonly access: ProjectAccessService,
    private readonly quality: QualitySettingsService,
    private readonly snapshots: ReleaseReadinessSnapshotsService,
    private readonly tenant: TenantContextService,
    private readonly config: AppConfigService,
  ) {}

  @OnEvent('project.history.refreshed', { promisify: true })
  async onHistoryRefreshed(event: ProjectHistoryRefreshedEvent): Promise<void> {
    await this.tenant.runAsSystem(event.organizationId, () => this.scanProject(event.projectId));
  }

  /** One scan of a project of the current tenant (the worker and the tests). */
  async scanProject(projectId: string, now = new Date()): Promise<QualityAlertScanResult> {
    const tally = Object.fromEntries(
      QUALITY_ALERT_TYPES.map((type) => [type, { detected: 0, created: 0, duplicates: 0 }]),
    ) as QualityAlertScanResult;
    const project = await this.alerts.project(projectId);
    const organizationId = this.tenant.get()?.organizationId;
    if (project === null || organizationId === undefined) return tally;
    const { config } = await this.quality.inForce(projectId);
    let members: Promise<Member[]> | null = null;
    const scan: Scan = {
      project,
      organizationId,
      now,
      settings: config.alerts,
      members: () => (members ??= this.alerts.activeMembers()),
      tally,
    };

    await this.safely(projectId, 'coverage_gap_critical_opened', () => this.criticalGaps(scan));
    await this.safely(projectId, 'coverage_gap_acceptance_expiring', () =>
      this.expiringAcceptances(scan),
    );
    await this.safely(projectId, 'release_readiness_degraded', () => this.readiness(scan));
    await this.safely(projectId, 'test_case_review_stale', () => this.staleReviews(scan));

    const found = QUALITY_ALERT_TYPES.filter((type) => tally[type].detected > 0);
    if (found.length > 0) {
      this.logger.log(
        `Quality alerts (project ${projectId}): ${found
          .map(
            (type) =>
              `${type} detected=${tally[type].detected} created=${tally[type].created} duplicates=${tally[type].duplicates}`,
          )
          .join('; ')}`,
      );
    }
    return tally;
  }

  // --- 1. Critical coverage gaps ----------------------------------------------

  /**
   * One alert per critical opening recorded by a history pass: a new gap, a gap
   * that escalated to critical, or a critical gap whose acceptance expired. A
   * reopening within the cool-down of a previous critical spell of the same
   * gap is not announced (flapping); neither is a gap accepted or resolved
   * since. `baseline` events (the state when tracking started) never alert.
   */
  private async criticalGaps(scan: Scan): Promise<void> {
    const { project, now } = scan;
    const events = await this.alerts.criticalGapEvents(
      project.id,
      new Date(now.getTime() - ALERT_LOOKBACK_MS),
    );
    for (const event of events) {
      if (event.event === 'changed' && event.previousSeverity === 'critical') continue;
      if (event.event !== 'expired') {
        const previous = await this.alerts.previousCriticalEvent(
          project.id,
          event.gapId,
          new Date(event.occurredAt.getTime() - GAP_ALERT_COOLDOWN_MS),
          event.occurredAt,
        );
        if (withinGapCooldown(previous?.occurredAt ?? null, event.occurredAt)) {
          this.logger.debug(`Critical gap ${event.gapId} reopened within the cool-down`);
          continue;
        }
        if ((await this.alerts.activeAcceptance(project.id, event.gapId, now)) !== null) continue;
      }
      if ((await this.alerts.openGap(project.id, event.gapId)) === null) continue;

      const type = 'coverage_gap_critical_opened';
      scan.tally[type].detected += 1;
      const occurrence =
        event.event === 'opened'
          ? 'opened'
          : event.event === 'changed'
            ? 'escalated'
            : 'acceptance_expired';
      const recipients = await this.holders(scan, ['risk.manage', 'analytics.read']);
      for (const member of recipients) {
        await this.send(scan, type, event.id, member, {
          vars: {
            recipientName: member.user.fullName,
            organizationName: project.organization.name,
            projectName: project.name,
            gapType: event.type,
            entityLabel: `${event.entityKey} — ${event.entityTitle}`,
            reason: humanize(event.reason),
            occurrence,
            detectedAt: event.occurredAt,
            gapsUrl: `${this.config.webBaseUrl}/coverage-gaps?severity=critical&type=${encodeURIComponent(event.type)}`,
          },
          metadata: {
            entityType: 'coverage_gap',
            entityId: event.gapId,
            gapId: event.gapId,
            gapType: event.type,
            gapEntityType: event.entityType,
            gapEntityKey: event.entityKey,
            gapEntityTitle: event.entityTitle,
            reason: event.reason,
            occurrence,
            eventId: event.id,
            detectedAt: event.occurredAt.toISOString(),
            projectId: project.id,
          },
        });
      }
    }
  }

  // --- 2. Acceptances about to expire -----------------------------------------

  /**
   * One notice per acceptance, `acceptanceExpiryNoticeDays` before it expires:
   * to the user who accepted it while they can still manage risk in the
   * project, otherwise to every member who can. A revoked acceptance is never
   * announced (and an undelivered notice is skipped as `alert_obsolete`); an
   * expired one gets no late "will expire" notice — the gap opens again and,
   * when critical, is announced as a critical gap.
   */
  private async expiringAcceptances(scan: Scan): Promise<void> {
    const { project, now, settings } = scan;
    const until = new Date(now.getTime() + settings.acceptanceExpiryNoticeDays * DAY_MS);
    const rows = await this.alerts.expiringAcceptances(project.id, now, until);
    for (const acceptance of rows) {
      if (!acceptanceNoticeDue(acceptance.expiresAt, now, settings.acceptanceExpiryNoticeDays))
        continue;
      const gap = await this.alerts.openGap(project.id, acceptance.gapId);
      if (gap === null || acceptance.expiresAt === null) continue;

      const type = 'coverage_gap_acceptance_expiring';
      scan.tally[type].detected += 1;
      const members = await scan.members();
      const accepter = members.find((member) => member.userId === acceptance.acceptedById);
      const recipients =
        accepter !== undefined &&
        (await this.holdsAll(scan, accepter, ['risk.manage', 'analytics.read']))
          ? [accepter]
          : await this.holders(scan, ['risk.manage', 'analytics.read']);
      const acceptedByName =
        accepter?.user.fullName ??
        (acceptance.acceptedById === null
          ? 'an unknown user'
          : ((await this.alerts.userName(acceptance.acceptedById))?.fullName ?? 'a former member'));
      for (const member of recipients) {
        await this.send(scan, type, acceptance.id, member, {
          vars: {
            recipientName: member.user.fullName,
            organizationName: project.organization.name,
            projectName: project.name,
            gapType: acceptance.gapType,
            entityLabel: `${gap.entityKey} — ${gap.entityTitle}`,
            acceptedByName,
            expiresAt: acceptance.expiresAt,
            gapsUrl: `${this.config.webBaseUrl}/coverage-gaps?acceptance=accepted&type=${encodeURIComponent(acceptance.gapType)}`,
          },
          metadata: {
            entityType: 'coverage_gap_acceptance',
            entityId: acceptance.id,
            acceptanceId: acceptance.id,
            gapId: acceptance.gapId,
            gapType: acceptance.gapType,
            gapEntityKey: gap.entityKey,
            gapEntityTitle: gap.entityTitle,
            acceptedByName,
            expiresAt: acceptance.expiresAt.toISOString(),
            projectId: project.id,
          },
        });
      }
    }
  }

  // --- 3. Readiness degraded ---------------------------------------------------

  /**
   * For each open release: record an `automatic` snapshot when the live
   * decision changed, then compare the latest snapshot with the one before.
   * GO → GO WITH RISKS, GO → NO-GO and GO WITH RISKS → NO-GO alert, once per
   * snapshot; improvements, INSUFFICIENT DATA and the same decision do not.
   * A manual capture that shows a degradation alerts too, except its author.
   */
  private async readiness(scan: Scan): Promise<void> {
    const { project, now } = scan;
    for (const release of await this.alerts.openReleases(project.id)) {
      try {
        await this.snapshots.observe(release.id);
      } catch (error: unknown) {
        this.logger.warn(`Readiness observation of release ${release.id} failed: ${text(error)}`);
        continue;
      }
      const { snapshots } = await this.snapshots.list(release.id);
      const [latest, previous] = snapshots;
      if (latest === undefined || previous === undefined || latest.trigger === 'released') continue;
      if (Date.parse(latest.capturedAt) < now.getTime() - ALERT_LOOKBACK_MS) continue;
      if (!isReadinessDegradation(previous.decision, latest.decision)) continue;

      const type = 'release_readiness_degraded';
      scan.tally[type].detected += 1;
      const full = await this.snapshots.get(release.id, latest.id);
      const findings = [...full.view.blockers, ...full.view.warnings]
        .slice(0, 3)
        .map((reason) => reason.message)
        .join('; ');
      const managers = await this.holders(scan, ['releases.manage', 'analytics.read']);
      const members = await scan.members();
      const owner = members.find((member) => member.userId === release.createdById);
      const recipients = [...managers];
      if (
        owner !== undefined &&
        !recipients.includes(owner) &&
        (await this.holdsAll(scan, owner, ['analytics.read']))
      ) {
        recipients.push(owner);
      }
      for (const member of recipients) {
        if (member.userId === latest.capturedBy?.id) continue; // never the actor
        await this.send(scan, type, latest.id, member, {
          vars: {
            recipientName: member.user.fullName,
            organizationName: project.organization.name,
            projectName: project.name,
            releaseName: `${release.name} (${release.version})`,
            fromDecision: previous.decision,
            toDecision: latest.decision,
            findings,
            capturedAt: new Date(latest.capturedAt),
            releaseUrl: `${this.config.webBaseUrl}/releases/${release.id}`,
          },
          metadata: {
            entityType: 'release',
            entityId: release.id,
            releaseId: release.id,
            releaseName: `${release.name} (${release.version})`,
            snapshotId: latest.id,
            fromDecision: previous.decision,
            toDecision: latest.decision,
            blockers: String(latest.blockers),
            warnings: String(latest.warnings),
            projectId: project.id,
          },
        });
      }
    }
  }

  // --- 4. Stale reviews --------------------------------------------------------

  /**
   * One reminder per review round and person once it has been open
   * `reviewStaleDays`: the reviewers still pending and the submitter, while
   * they can see the project. A round that closes stops further reminders, and
   * an undelivered one is skipped as `alert_obsolete`.
   */
  private async staleReviews(scan: Scan): Promise<void> {
    const { project, now, settings } = scan;
    const rows = await this.alerts.staleReviews(
      project.id,
      new Date(now.getTime() - settings.reviewStaleDays * DAY_MS),
    );
    for (const review of rows) {
      if (!reviewIsStale(review.submittedAt, now, settings.reviewStaleDays)) continue;
      const type = 'test_case_review_stale';
      scan.tally[type].detected += 1;
      const reviewers = new Set(review.reviewers.map((row) => row.userId));
      const targets = [...reviewers];
      if (review.submittedById !== null && !reviewers.has(review.submittedById)) {
        targets.push(review.submittedById);
      }
      const members = await scan.members();
      const days = daysOpen(review.submittedAt, now);
      for (const userId of targets) {
        const member = members.find((entry) => entry.userId === userId);
        if (member === undefined) continue;
        if (!(await this.access.memberSees(project.id, userId, member.role))) continue;
        const role = reviewers.has(userId) ? 'reviewer' : 'submitter';
        await this.send(scan, type, review.id, member, {
          vars: {
            recipientName: member.user.fullName,
            organizationName: project.organization.name,
            projectName: project.name,
            caseTitle: `${review.testCase.key} — ${review.testCase.title}`,
            version: review.version,
            daysOpen: days,
            role,
            caseUrl: `${this.config.webBaseUrl}/test-cases/${review.testCaseId}`,
          },
          metadata: {
            entityType: 'test_case',
            entityId: review.testCaseId,
            testCaseKey: review.testCase.key,
            testCaseTitle: review.testCase.title,
            reviewId: review.id,
            version: String(review.version),
            daysOpen: String(days),
            role,
            projectId: project.id,
          },
        });
      }
    }
  }

  // --- Helpers -----------------------------------------------------------------

  /** Members holding every permission in the project, by the screens' own rule. */
  private async holders(scan: Scan, permissions: readonly Permission[]): Promise<Member[]> {
    const result: Member[] = [];
    for (const member of await scan.members()) {
      if (await this.holdsAll(scan, member, permissions)) result.push(member);
    }
    return result;
  }

  private async holdsAll(
    scan: Scan,
    member: Member,
    permissions: readonly Permission[],
  ): Promise<boolean> {
    for (const permission of permissions) {
      if (
        !(await this.access.memberHasPermission(
          scan.project.id,
          member.userId,
          member.role,
          permission,
        ))
      ) {
        return false;
      }
    }
    return true;
  }

  private async send<T extends QualityAlertType>(
    scan: Scan,
    type: T,
    occurrenceId: string,
    member: Member,
    content: {
      vars: Parameters<NotificationsService['announce']>[0]['vars'] & object;
      metadata: Record<string, string>;
    },
  ): Promise<void> {
    const recipient: Recipient = {
      userId: member.user.id,
      email: member.user.email,
      fullName: member.user.fullName,
    };
    const created = await this.notifications.announce({
      type,
      organizationId: scan.organizationId,
      recipient,
      dedupeKey: qualityAlertDedupeKey(type, scan.organizationId, occurrenceId, member.userId),
      vars: content.vars as never,
      metadata: content.metadata,
    });
    if (created) scan.tally[type].created += 1;
    else scan.tally[type].duplicates += 1;
  }

  private async safely(projectId: string, type: QualityAlertType, work: () => Promise<void>) {
    try {
      await work();
    } catch (error: unknown) {
      this.logger.error(`Quality alert scan ${type} failed (project ${projectId}): ${text(error)}`);
    }
  }
}

function humanize(value: string): string {
  return value.replaceAll('_', ' ');
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { ReadinessDecision };
