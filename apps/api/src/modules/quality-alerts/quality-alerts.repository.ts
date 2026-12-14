import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

/** The reads of the S8-F5 alert scan; all scoped to the tenant being scanned. */
@Injectable()
export class QualityAlertsRepository extends TenantAwareRepository {
  constructor(db: PrismaService, tenant: TenantContextService) {
    super(db, tenant);
  }

  project(projectId: string) {
    return this.prisma.project.findFirst({
      where: this.scope({ id: projectId, deletedAt: null }),
      select: { id: true, key: true, name: true, organization: { select: { name: true } } },
    });
  }

  /** Active members with an active account: the only people an alert may go to. */
  activeMembers() {
    return this.prisma.organizationMember.findMany({
      where: this.scope({
        status: 'active' as const,
        deletedAt: null,
        user: { isActive: true, deletedAt: null },
      }),
      select: {
        userId: true,
        role: true,
        user: { select: { id: true, email: true, fullName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  userName(id: string) {
    return this.prisma.user.findFirst({ where: { id }, select: { fullName: true } });
  }

  /** Critical gap events since `since`: openings, escalations and acceptance expiries. */
  criticalGapEvents(projectId: string, since: Date) {
    return this.prisma.coverageGapEvent.findMany({
      where: this.scope({
        projectId,
        severity: 'critical' as const,
        event: { in: ['opened' as const, 'changed' as const, 'expired' as const] },
        occurredAt: { gte: since },
      }),
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** The latest time the gap was already critical in `[from, before)`. */
  previousCriticalEvent(projectId: string, gapId: string, from: Date, before: Date) {
    return this.prisma.coverageGapEvent.findFirst({
      where: this.scope({
        projectId,
        gapId,
        severity: 'critical' as const,
        event: { in: ['baseline' as const, 'opened' as const, 'changed' as const] },
        occurredAt: { gte: from, lt: before },
      }),
      orderBy: { occurredAt: 'desc' },
      select: { occurredAt: true },
    });
  }

  /** The gap as the last history pass saw it, or null when it is no longer open. */
  openGap(projectId: string, gapId: string) {
    return this.prisma.coverageGapState.findFirst({
      where: this.scope({ projectId, gapId }),
      select: { entityKey: true, entityTitle: true, type: true, reason: true },
    });
  }

  activeAcceptance(projectId: string, gapId: string, now: Date) {
    return this.prisma.coverageGapAcceptance.findFirst({
      where: this.scope({
        projectId,
        gapId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      }),
      select: { id: true },
    });
  }

  /** Unrevoked acceptances expiring in `(now, until]`. */
  expiringAcceptances(projectId: string, now: Date, until: Date) {
    return this.prisma.coverageGapAcceptance.findMany({
      where: this.scope({ projectId, revokedAt: null, expiresAt: { gt: now, lte: until } }),
      select: { id: true, gapId: true, gapType: true, acceptedById: true, expiresAt: true },
      orderBy: { expiresAt: 'asc' },
    });
  }

  openReleases(projectId: string) {
    return this.prisma.release.findMany({
      where: this.scope({
        projectId,
        status: { in: ['planned' as const, 'in_progress' as const] },
      }),
      select: { id: true, name: true, version: true, createdById: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Open review rounds submitted at or before `before`, with their pending reviewers. */
  staleReviews(projectId: string, before: Date) {
    return this.prisma.testCaseReview.findMany({
      where: this.scope({ projectId, status: 'open' as const, submittedAt: { lte: before } }),
      select: {
        id: true,
        version: true,
        submittedAt: true,
        submittedById: true,
        testCaseId: true,
        testCase: { select: { key: true, title: true } },
        reviewers: {
          where: { decision: 'pending', removedAt: null },
          select: { userId: true },
        },
      },
      orderBy: { submittedAt: 'asc' },
    });
  }
}
