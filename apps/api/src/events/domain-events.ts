import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { DefectStatus, OrganizationRole } from '@prisma/client';
import type { AccountEmailLocale } from '@qa-flow-hub/shared';

/**
 * Domain events: facts a business module announces after it has committed
 * them, without knowing who listens. Today the only listener is
 * `NotificationsService`; tomorrow a webhook or an in-app inbox subscribes to
 * the same names and the emitting module does not change.
 *
 * Payloads carry ids and the few values a listener would otherwise re-read.
 * They never carry secrets: the invitation event has the acceptance URL
 * because the email needs it, and the notification pipeline is the only place
 * that reads it — nothing persists or logs the payload.
 */

export interface InvitationIssuedEvent {
  organizationId: string;
  invitationId: string;
  email: string;
  role: OrganizationRole;
  invitedByUserId: string;
  acceptUrl: string;
  expiresAt: Date;
  /** 0 on first issue, then the resend count; each value produces its own mail. */
  resendCount: number;
}

/**
 * An account was created and committed. Only the id and the sign-up language:
 * the listener reads the address and the name itself, and nothing about an
 * invitation or an organization travels here.
 */
export interface AccountCreatedEvent {
  userId: string;
  locale: AccountEmailLocale;
}

export interface PasswordChangedEvent {
  userId: string;
  changedAt: Date;
}

/** A recovery link was issued. The URL carries the plaintext token, so the
 * event is only consumed in-process to render the email. */
export interface PasswordResetRequestedEvent {
  userId: string;
  tokenId: string;
  resetUrl: string;
  expiresAt: Date;
}

/**
 * A mock invoice of the active organization reached `paid`. Ids only: the
 * listener reads the invoice under the tenant scope. Declared for the
 * simulated-invoice email; nothing publishes or consumes it yet.
 */
export interface SimulatedInvoicePaidEvent {
  organizationId: string;
  invoiceId: string;
}

export interface TestRunCasesAssignedEvent {
  organizationId: string;
  projectId: string;
  testRunId: string;
  assigneeUserId: string;
  actorUserId: string;
  /** The run cases this operation assigned; the same set again is not news. */
  runCaseIds: readonly string[];
}

export interface TestRunCompletedEvent {
  organizationId: string;
  projectId: string;
  testRunId: string;
  actorUserId: string;
  completedAt: Date;
}

export interface DefectAssignedEvent {
  organizationId: string;
  projectId: string;
  defectId: string;
  assigneeUserId: string;
  actorUserId: string;
  changedAt: Date;
}

export interface DefectStatusChangedEvent {
  organizationId: string;
  projectId: string;
  defectId: string;
  fromStatus: DefectStatus;
  toStatus: DefectStatus;
  actorUserId: string;
  changedAt: Date;
}

/** A test case version was sent for review (S7-F10 debt); reviewers hear about it. */
export interface TestCaseReviewRequestedEvent {
  organizationId: string;
  projectId: string;
  testCaseId: string;
  reviewId: string;
  version: number;
  reviewerUserIds: readonly string[];
  actorUserId: string;
}

/** A review round closed approved or with requested changes; submitter and author hear about it. */
export interface TestCaseReviewClosedEvent {
  organizationId: string;
  projectId: string;
  testCaseId: string;
  reviewId: string;
  version: number;
  outcome: 'approved' | 'changes_requested';
  recipientUserIds: readonly string[];
  actorUserId: string;
  comment: string | null;
}

/**
 * A history pass of a project committed (S8-F2); the S8-F5 alert scan looks
 * at what it recorded. Emitted by the worker, never by a request.
 */
export interface ProjectHistoryRefreshedEvent {
  organizationId: string;
  projectId: string;
}

export interface DomainEventMap {
  'organization.invitation.issued': InvitationIssuedEvent;
  'user.account.created': AccountCreatedEvent;
  'user.password.changed': PasswordChangedEvent;
  'user.password_reset.requested': PasswordResetRequestedEvent;
  'test_run.cases.assigned': TestRunCasesAssignedEvent;
  'test_run.completed': TestRunCompletedEvent;
  'defect.assigned': DefectAssignedEvent;
  'defect.status.changed': DefectStatusChangedEvent;
  'test_case.review.requested': TestCaseReviewRequestedEvent;
  'test_case.review.closed': TestCaseReviewClosedEvent;
  'project.history.refreshed': ProjectHistoryRefreshedEvent;
  'billing.invoice.simulated_paid': SimulatedInvoicePaidEvent;
}

export type DomainEventName = keyof DomainEventMap;

/**
 * Typed façade over the in-process emitter.
 *
 * `publish` awaits the listeners. That is a deliberate S2-F6 trade: the
 * request that assigned a defect returns only after the notification row is
 * written and the mock provider answered, so a test can assert on the ledger
 * right after the response and nothing is lost when the process exits. The
 * cost is latency equal to the slowest listener, which with the mock is zero
 * and with a real provider would argue for a persisted queue (see
 * docs/technical-debt.md). Listener errors are logged by the emitter module
 * (`suppressErrors`) and never fail the request: the business write already
 * happened, and failing the caller for a mail would be lying about it.
 */
@Injectable()
export class DomainEventsPublisher {
  private readonly logger = new Logger(DomainEventsPublisher.name);

  constructor(private readonly emitter: EventEmitter2) {}

  async publish<N extends DomainEventName>(name: N, payload: DomainEventMap[N]): Promise<void> {
    try {
      await this.emitter.emitAsync(name, payload);
    } catch (error: unknown) {
      this.logger.error(
        `Listener failed for ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
