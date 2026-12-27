import { QueryClientProvider } from '@tanstack/react-query';
import { Navigate, RouterProvider, createBrowserRouter } from 'react-router-dom';
import { AuthProvider } from '../auth/auth-context';
import { AppLayout } from '../components/AppLayout';
import { ProtectedRoute } from '../components/ProtectedRoute';
import { ProjectProvider } from '../project/project-context';
import { BillingPage } from '../pages/BillingPage';
import { DashboardPage } from '../pages/DashboardPage';
import { MockCheckoutPage } from '../pages/MockCheckoutPage';
import { DefectsPage } from '../pages/DefectsPage';
import { ApiKeysPage } from '../pages/ApiKeysPage';
import { ReleaseDetailPage } from '../pages/ReleaseDetailPage';
import { ReleasesPage } from '../pages/ReleasesPage';
import { WorkItemDetailPage } from '../pages/WorkItemDetailPage';
import { BoardPage } from '../pages/BoardPage';
import { KanbanPage } from '../pages/KanbanPage';
import { BuildDetailPage } from '../pages/BuildDetailPage';
import { DeploymentDetailPage } from '../pages/DeploymentDetailPage';
import { DeploymentsPage } from '../pages/DeploymentsPage';
import { ReleasePipelinePage } from '../pages/ReleasePipelinePage';
import { EnvironmentDetailPage } from '../pages/EnvironmentDetailPage';
import { EnvironmentsPage } from '../pages/EnvironmentsPage';
import { QualityGatesPage } from '../pages/QualityGatesPage';
import { ApprovalRulesPage } from '../pages/ApprovalRulesPage';
import { BuildsPage } from '../pages/BuildsPage';
import { CodeReviewDetailPage } from '../pages/CodeReviewDetailPage';
import { CodeReviewsPage } from '../pages/CodeReviewsPage';
import { DevelopmentPage } from '../pages/DevelopmentPage';
import { SprintDetailPage } from '../pages/SprintDetailPage';
import { SprintsPage } from '../pages/SprintsPage';
import { WorkItemsPage } from '../pages/WorkItemsPage';
import { BacklogPage } from '../pages/BacklogPage';
import { HierarchyPage } from '../pages/HierarchyPage';
import { CustomizationPage } from '../pages/CustomizationPage';
import { ImportPage } from '../pages/ImportPage';
import { PrintableMatrixPage } from '../pages/PrintableMatrixPage';
import { PrintableReadinessPage } from '../pages/PrintableReadinessPage';
import { PrintableRunPage } from '../pages/PrintableRunPage';
import { IntegrationsPage } from '../pages/IntegrationsPage';
import { LoginPage } from '../pages/LoginPage';
import { ForgotPasswordPage } from '../pages/ForgotPasswordPage';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import { I18nProvider, useI18n } from '../i18n/i18n';
import { MembersPage } from '../pages/MembersPage';
import { NotificationsPage } from '../pages/NotificationsPage';
import { ProjectAccessPage } from '../pages/ProjectAccessPage';
import { OrganizationsPage } from '../pages/OrganizationsPage';
import { ProfilePage } from '../pages/ProfilePage';
import { ProjectsPage } from '../pages/ProjectsPage';
import { ProjectSummaryPage } from '../pages/ProjectSummaryPage';
import { RegisterPage } from '../pages/RegisterPage';
import { RequirementsPage } from '../pages/RequirementsPage';
import { RequirementDetailPage } from '../pages/RequirementDetailPage';
import { RunExecutionPage } from '../pages/RunExecutionPage';
import { TestCaseEditorPage } from '../pages/TestCaseEditorPage';
import { TestCasesPage } from '../pages/TestCasesPage';
import { TestRunsPage } from '../pages/TestRunsPage';
import { TestPlansPage } from '../pages/TestPlansPage';
import { TestPlanDetailPage } from '../pages/TestPlanDetailPage';
import { TestCycleDetailPage } from '../pages/TestCycleDetailPage';
import { ExploratorySessionsPage } from '../pages/ExploratorySessionsPage';
import { ExploratorySessionDetailPage } from '../pages/ExploratorySessionDetailPage';
import { FlakyTestsPage } from '../pages/FlakyTestsPage';
import { RiskPage } from '../pages/RiskPage';
import { CoverageGapsPage } from '../pages/CoverageGapsPage';
import { FlakyTestDetailPage } from '../pages/FlakyTestDetailPage';
import { QaMetricsPage } from '../pages/QaMetricsPage';
import { QualitySettingsPage } from '../pages/QualitySettingsPage';
import { OrganizationAnalyticsPage } from '../pages/OrganizationAnalyticsPage';
import { ExternalTraceabilityPage } from '../pages/ExternalTraceabilityPage';
import { TraceabilityPage } from '../pages/TraceabilityPage';
import { createQueryClient } from './query-client';

export const queryClient = createQueryClient();

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  {
    element: <ProtectedRoute />,
    children: [
      { path: '/organizations', element: <OrganizationsPage /> },
      { path: '/print/traceability', element: <PrintableMatrixPage /> },
      { path: '/print/test-runs/:runId', element: <PrintableRunPage /> },
      { path: '/print/releases/:releaseId/readiness', element: <PrintableReadinessPage /> },
      {
        element: <AppLayout />,
        children: [
          { path: '/dashboard', element: <DashboardPage /> },
          { path: '/projects', element: <ProjectsPage /> },
          { path: '/projects/:projectId', element: <ProjectSummaryPage /> },
          { path: '/requirements', element: <RequirementsPage /> },
          { path: '/requirements/:requirementId', element: <RequirementDetailPage /> },
          { path: '/backlog', element: <BacklogPage /> },
          { path: '/hierarchy', element: <HierarchyPage /> },
          { path: '/sprints', element: <SprintsPage /> },
          { path: '/board', element: <BoardPage /> },
          { path: '/kanban', element: <KanbanPage /> },
          { path: '/development', element: <DevelopmentPage /> },
          { path: '/builds', element: <BuildsPage /> },
          { path: '/builds/:buildId', element: <BuildDetailPage /> },
          { path: '/deployments', element: <DeploymentsPage /> },
          { path: '/deployments/:deploymentId', element: <DeploymentDetailPage /> },
          { path: '/environments', element: <EnvironmentsPage /> },
          { path: '/quality-gates', element: <QualityGatesPage /> },
          { path: '/approval-rules', element: <ApprovalRulesPage /> },
          { path: '/environments/:environmentId', element: <EnvironmentDetailPage /> },
          { path: '/code-reviews', element: <CodeReviewsPage /> },
          { path: '/code-reviews/:reviewId', element: <CodeReviewDetailPage /> },
          { path: '/sprints/:sprintId', element: <SprintDetailPage /> },
          { path: '/work-items', element: <WorkItemsPage /> },
          { path: '/work-items/:workItemId', element: <WorkItemDetailPage /> },
          { path: '/test-cases', element: <TestCasesPage /> },
          { path: '/test-cases/:caseId', element: <TestCaseEditorPage /> },
          { path: '/imports', element: <ImportPage /> },
          { path: '/api-keys', element: <ApiKeysPage /> },
          { path: '/releases', element: <ReleasesPage /> },
          { path: '/customization', element: <CustomizationPage /> },
          { path: '/releases/:releaseId', element: <ReleaseDetailPage /> },
          { path: '/releases/:releaseId/pipeline', element: <ReleasePipelinePage /> },
          { path: '/test-plans', element: <TestPlansPage /> },
          { path: '/test-plans/:planId', element: <TestPlanDetailPage /> },
          { path: '/test-cycles/:cycleId', element: <TestCycleDetailPage /> },
          { path: '/exploratory-sessions', element: <ExploratorySessionsPage /> },
          { path: '/flaky-tests', element: <FlakyTestsPage /> },
          { path: '/flaky-tests/:testCaseId', element: <FlakyTestDetailPage /> },
          { path: '/risk', element: <RiskPage /> },
          { path: '/coverage-gaps', element: <CoverageGapsPage /> },
          { path: '/qa-metrics', element: <QaMetricsPage /> },
          { path: '/analytics/organization', element: <OrganizationAnalyticsPage /> },
          {
            path: '/exploratory-sessions/:sessionId',
            element: <ExploratorySessionDetailPage />,
          },
          { path: '/test-runs', element: <TestRunsPage /> },
          { path: '/test-runs/:runId', element: <RunExecutionPage /> },
          { path: '/defects', element: <DefectsPage /> },
          { path: '/traceability', element: <TraceabilityPage /> },
          { path: '/external-traceability', element: <ExternalTraceabilityPage /> },
          { path: '/members', element: <MembersPage /> },
          { path: '/project-access', element: <ProjectAccessPage /> },
          { path: '/settings/integrations', element: <IntegrationsPage /> },
          { path: '/settings/quality', element: <QualitySettingsPage /> },
          { path: '/notifications', element: <NotificationsPage /> },
          { path: '/profile', element: <ProfilePage /> },
          { path: '/billing', element: <BillingPage /> },
          { path: '/billing/checkout/:sessionId', element: <MockCheckoutPage /> },
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/dashboard" replace /> },
]);

/** Remounts the routed tree when the language changes, so every screen re-renders in it. */
function LocalizedRouter(): React.JSX.Element {
  const { locale } = useI18n();
  return <RouterProvider key={locale} router={router} />;
}

export function App(): React.JSX.Element {
  return (
    <I18nProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ProjectProvider>
            <LocalizedRouter />
          </ProjectProvider>
        </AuthProvider>
      </QueryClientProvider>
    </I18nProvider>
  );
}
