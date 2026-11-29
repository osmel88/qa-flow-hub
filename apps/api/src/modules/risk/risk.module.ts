import { Module } from '@nestjs/common';
import { FlakyModule } from '../flaky/flaky.module';
import { ProjectsModule } from '../projects/projects.module';
import { TestPlansModule } from '../test-plans/test-plans.module';
import { RiskController } from './risk.controller';
import { RiskRepository } from './risk.repository';
import { RiskService } from './risk.service';

@Module({
  imports: [ProjectsModule, FlakyModule, TestPlansModule],
  controllers: [RiskController],
  providers: [RiskService, RiskRepository],
  exports: [RiskService],
})
export class RiskModule {}
