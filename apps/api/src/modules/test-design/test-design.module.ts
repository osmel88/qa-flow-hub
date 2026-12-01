import { CustomizationModule } from '../customization/customization.module';
import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { TraceabilityLinksModule } from '../traceability/traceability-links.module';
import { TestCaseReviewPolicyModule } from './test-case-review-policy.module';
import { TestCaseReviewsController } from './test-case-reviews.controller';
import { TestCaseReviewsRepository } from './test-case-reviews.repository';
import { TestCaseReviewsService } from './test-case-reviews.service';
import { TestDesignController } from './test-design.controller';
import { TestDesignRepository } from './test-design.repository';
import { TestDesignService } from './test-design.service';

@Module({
  imports: [
    CustomizationModule,
    ProjectsModule,
    TraceabilityLinksModule,
    TestCaseReviewPolicyModule,
  ],
  controllers: [TestDesignController, TestCaseReviewsController],
  providers: [
    TestDesignService,
    TestDesignRepository,
    TestCaseReviewsService,
    TestCaseReviewsRepository,
  ],
  exports: [TestDesignService, TestDesignRepository],
})
export class TestDesignModule {}
