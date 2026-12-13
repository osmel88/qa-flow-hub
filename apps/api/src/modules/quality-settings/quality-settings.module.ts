import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { QualitySettingsController } from './quality-settings.controller';
import { QualitySettingsRepository } from './quality-settings.repository';
import { QualitySettingsService } from './quality-settings.service';

@Module({
  imports: [ProjectsModule],
  controllers: [QualitySettingsController],
  providers: [QualitySettingsService, QualitySettingsRepository],
  exports: [QualitySettingsService],
})
export class QualitySettingsModule {}
