import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProjectsModule } from '../projects/projects.module';
import { QualitySettingsModule } from '../quality-settings/quality-settings.module';
import { ReleasesModule } from '../releases/releases.module';
import { QualityAlertsRepository } from './quality-alerts.repository';
import { QualityAlertsService } from './quality-alerts.service';

/**
 * Operational quality alerts (S8-F5). Depends on the modules whose facts it
 * reads and on the notification pipeline it feeds; nothing depends on it —
 * it hears about history passes through a domain event.
 */
@Module({
  imports: [NotificationsModule, ProjectsModule, QualitySettingsModule, ReleasesModule],
  providers: [QualityAlertsRepository, QualityAlertsService],
  exports: [QualityAlertsService],
})
export class QualityAlertsModule {}
