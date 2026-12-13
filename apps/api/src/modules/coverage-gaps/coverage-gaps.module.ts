import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { RiskModule } from '../risk/risk.module';
import { TestCaseReviewPolicyModule } from '../test-design/test-case-review-policy.module';
import { CoverageGapsController } from './coverage-gaps.controller';
import { CoverageGapsRepository } from './coverage-gaps.repository';
import { CoverageGapsService } from './coverage-gaps.service';

@Module({
  imports: [ProjectsModule, RiskModule, TestCaseReviewPolicyModule],
  controllers: [CoverageGapsController],
  providers: [CoverageGapsService, CoverageGapsRepository],
  exports: [CoverageGapsService, CoverageGapsRepository],
})
export class CoverageGapsModule {}
