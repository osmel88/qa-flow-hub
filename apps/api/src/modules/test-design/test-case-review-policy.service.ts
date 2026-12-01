import { Injectable } from '@nestjs/common';
import { AuditAction } from '@prisma/client';
import {
  DEFAULT_TEST_CASE_REVIEW_POLICY,
  NotApprovedCase,
  TestCaseApprovalMode,
  TestCaseReviewPolicy,
  TestCaseReviewSettingsInput,
  TestCaseReviewSettingsView,
  isApprovedVersion,
  testCaseReviewSettingsSchema,
} from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { NotFoundError, TestCaseNotApprovedError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { TestCaseReviewPolicyRepository } from './test-case-review-policy.repository';

/**
 * Project review policy (S7-F10 debt) and its enforcement. With
 * `reviewRequired` off (the default, and every project created before the
 * policy existed) nothing is checked. With it on, the controlled contexts
 * listed in docs/stage-7-roadmap.md refuse cases that are not approved at
 * their current version with TEST_CASE_NOT_APPROVED.
 */
@Injectable()
export class TestCaseReviewPolicyService {
  constructor(
    private readonly policies: TestCaseReviewPolicyRepository,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The policy of an already authorized project. */
  async policy(projectId: string, tx?: PrismaTransaction): Promise<TestCaseReviewPolicy> {
    const row = await this.policies.setting(projectId, tx);
    if (row === null) return { ...DEFAULT_TEST_CASE_REVIEW_POLICY };
    return {
      reviewRequired: row.reviewRequired,
      approvalMode: row.approvalMode as TestCaseApprovalMode,
      requiredApprovals: row.requiredApprovals,
      selfApproval: 'forbidden',
    };
  }

  async settings(projectIdInput: string): Promise<TestCaseReviewSettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const row = await this.policies.setting(projectId);
    return {
      projectId,
      ...(await this.policy(projectId)),
      customized: row !== null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  async updateSettings(
    input: TestCaseReviewSettingsInput,
    userId: string,
  ): Promise<TestCaseReviewSettingsView> {
    const parsed = testCaseReviewSettingsSchema.parse(input);
    const projectId = await this.requireProject(parsed.projectId);
    await this.prisma.runInTransaction(async (tx) => {
      const before = await this.policy(projectId, tx);
      const after = {
        reviewRequired: parsed.reviewRequired,
        approvalMode: parsed.approvalMode,
        requiredApprovals: parsed.requiredApprovals,
        selfApproval: parsed.selfApproval,
      };
      await this.policies.upsertSetting(projectId, after, userId, tx);
      await this.audit.record(
        {
          action: AuditAction.update,
          entityType: 'TestCaseReviewSetting',
          entityId: projectId,
          summary: `Test case review policy: ${after.reviewRequired ? 'review required' : 'review optional'}, ${
            after.approvalMode === 'unanimous'
              ? 'unanimous approval'
              : `${after.requiredApprovals} approval(s)`
          }`,
          changes: { before: { ...before }, after },
        },
        tx,
      );
    });
    return this.settings(projectId);
  }

  /**
   * Refuses `testCaseIds` that are not approved at their current version
   * when the project requires review. `action` completes the message
   * ("starting the plan is refused").
   */
  async assertApproved(
    projectId: string,
    testCaseIds: readonly string[],
    action: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    if (testCaseIds.length === 0) return;
    if (!(await this.policy(projectId, tx)).reviewRequired) return;
    const rows = await this.policies.reviewStates(projectId, testCaseIds, tx);
    const refused: NotApprovedCase[] = rows
      .filter((row) => !isApprovedVersion(row))
      .map((row) => ({
        testCaseId: row.id,
        key: row.key,
        reviewStatus: row.reviewStatus,
        currentVersion: row.version,
        approvedVersion: row.approvedVersion,
      }));
    if (refused.length > 0) throw new TestCaseNotApprovedError(action, refused);
  }

  /** Every case of a run, when the run belongs to a plan or cycle. */
  async assertRunApproved(
    projectId: string,
    testRunId: string,
    action: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    if (!(await this.policy(projectId, tx)).reviewRequired) return;
    if (!(await this.policies.runIsControlled(testRunId, tx))) return;
    const rows = await this.policies.runCaseIds(testRunId, tx);
    await this.assertApproved(
      projectId,
      rows.map((row) => row.testCaseId),
      action,
      tx,
    );
  }

  /** Every case of a run about to join a plan or cycle. */
  async assertRunCasesApproved(
    projectId: string,
    testRunId: string,
    action: string,
    tx: PrismaTransaction,
  ): Promise<void> {
    if (!(await this.policy(projectId, tx)).reviewRequired) return;
    const rows = await this.policies.runCaseIds(testRunId, tx);
    await this.assertApproved(
      projectId,
      rows.map((row) => row.testCaseId),
      action,
      tx,
    );
  }

  async runIsControlled(testRunId: string, tx: PrismaTransaction): Promise<boolean> {
    return this.policies.runIsControlled(testRunId, tx);
  }

  private async requireProject(projectIdInput: string): Promise<string> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) throw new NotFoundError('Project');
    return projectId;
  }
}
