import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { DomainEventsModule } from './events/domain-events.module';
import { ObservabilityModule } from './observability/observability.module';
import { AuditModule } from './modules/audit/audit.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DefectsModule } from './modules/defects/defects.module';
import { HealthModule } from './modules/health/health.module';
import { ExportsModule } from './modules/exports/exports.module';
import { ProjectionsModule } from './modules/projections/projections.module';
import { HistoryModule } from './modules/history/history.module';
import { QualitySettingsModule } from './modules/quality-settings/quality-settings.module';
import { AutomationModule } from './modules/automation/automation.module';
import { ReleasesModule } from './modules/releases/releases.module';
import { CustomizationModule } from './modules/customization/customization.module';
import { WorkItemsModule } from './modules/work-items/work-items.module';
import { SprintsModule } from './modules/sprints/sprints.module';
import { KanbanModule } from './modules/kanban/kanban.module';
import { CodeReviewsModule } from './modules/code-reviews/code-reviews.module';
import { DevelopmentModule } from './modules/development/development.module';
import { ImportsModule } from './modules/imports/imports.module';
import { SecretsModule } from './secrets/secrets.module';
import { IntegrationSettingsModule } from './modules/integrations/integration-settings.module';
import { AttachmentsModule } from './modules/attachments/attachments.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { QualityAlertsModule } from './modules/quality-alerts/quality-alerts.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { RequirementsModule } from './modules/requirements/requirements.module';
import { RequirementLinksModule } from './modules/requirement-links/requirement-links.module';
import { TestDesignModule } from './modules/test-design/test-design.module';
import { TestRunsModule } from './modules/test-runs/test-runs.module';
import { TestPlansModule } from './modules/test-plans/test-plans.module';
import { ExploratoryModule } from './modules/exploratory/exploratory.module';
import { FlakyModule } from './modules/flaky/flaky.module';
import { RiskModule } from './modules/risk/risk.module';
import { CoverageGapsModule } from './modules/coverage-gaps/coverage-gaps.module';
import { TraceabilityModule } from './modules/traceability/traceability.module';

/**
 * Composition root of the modular monolith.
 *
 * Feature modules are registered here and nowhere else, which makes the module
 * graph readable at a glance and keeps cross-module imports honest: if a module
 * needs another module's data, it imports that module and uses its public
 * service, instead of reaching into its repository.
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    ObservabilityModule,
    // In-process event bus. Audit and future integration side effects subscribe
    // to domain events instead of being called inline from services.
    EventEmitterModule.forRoot({ global: true, wildcard: true, verboseMemoryLeak: true }),
    DomainEventsModule,
    AuditModule,
    HealthModule,
    SecretsModule,
    AuthModule,
    OrganizationsModule,
    ProjectsModule,
    RequirementsModule,
    RequirementLinksModule,
    TestDesignModule,
    TestRunsModule,
    TestPlansModule,
    ExploratoryModule,
    FlakyModule,
    RiskModule,
    CoverageGapsModule,
    DefectsModule,
    TraceabilityModule,
    DashboardModule,
    IntegrationsModule,
    BillingModule,
    IntegrationSettingsModule,
    NotificationsModule,
    QualityAlertsModule,
    AttachmentsModule,
    ImportsModule,
    AutomationModule,
    ReleasesModule,
    CustomizationModule,
    WorkItemsModule,
    SprintsModule,
    KanbanModule,
    DevelopmentModule,
    CodeReviewsModule,
    ExportsModule,
    ProjectionsModule,
    HistoryModule,
    QualitySettingsModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Every route, including the health probe: a request without a context is
    // a request whose logs cannot be correlated.
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
