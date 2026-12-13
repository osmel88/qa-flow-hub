import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { QualitySettingsModule } from '../quality-settings/quality-settings.module';
import { FlakyController } from './flaky.controller';
import { FlakyRepository } from './flaky.repository';
import { FlakyService } from './flaky.service';

@Module({
  imports: [QualitySettingsModule, ProjectsModule],
  controllers: [FlakyController],
  providers: [FlakyService, FlakyRepository],
  exports: [FlakyService],
})
export class FlakyModule {}
