import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { TestCaseReviewPolicyController } from './test-case-review-policy.controller';
import { TestCaseReviewPolicyRepository } from './test-case-review-policy.repository';
import { TestCaseReviewPolicyService } from './test-case-review-policy.service';

/** Shared by test design, plans, cycles and runs; depends on nothing of theirs. */
@Module({
  imports: [ProjectsModule],
  controllers: [TestCaseReviewPolicyController],
  providers: [TestCaseReviewPolicyService, TestCaseReviewPolicyRepository],
  exports: [TestCaseReviewPolicyService],
})
export class TestCaseReviewPolicyModule {}
