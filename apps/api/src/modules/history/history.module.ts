import { Module } from '@nestjs/common';
import { CoverageGapsModule } from '../coverage-gaps/coverage-gaps.module';
import { FlakyModule } from '../flaky/flaky.module';
import { ProjectsModule } from '../projects/projects.module';
import { QualitySettingsModule } from '../quality-settings/quality-settings.module';
import { RiskModule } from '../risk/risk.module';
import { TestCaseReviewPolicyModule } from '../test-design/test-case-review-policy.module';
import { HistoryController } from './history.controller';
import { HistoryRepository } from './history.repository';
import { HistoryService } from './history.service';
import { HistoryWorker } from './history.worker';

/** Historical snapshots and trends (S8-F2). */
@Module({
  imports: [
    QualitySettingsModule,
    CoverageGapsModule,
    FlakyModule,
    ProjectsModule,
    RiskModule,
    TestCaseReviewPolicyModule,
  ],
  controllers: [HistoryController],
  providers: [HistoryService, HistoryRepository, HistoryWorker],
  exports: [HistoryService],
})
export class HistoryModule {}
