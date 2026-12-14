/** Spanish catalogs, one module per English namespace. */
import { apiKeys } from './apiKeys';
import { approvalRules } from './approvalRules';
import { backlog } from './backlog';
import { billing } from './billing';
import { board } from './board';
import { buildDetail } from './buildDetail';
import { builds } from './builds';
import { c_attachmentsPanel } from './c_attachmentsPanel';
import { c_billingBanner } from './c_billingBanner';
import { c_billingFormat } from './c_billingFormat';
import { c_charts } from './c_charts';
import { c_coverageLinks } from './c_coverageLinks';
import { c_customFieldInputs } from './c_customFieldInputs';
import { c_developmentStatusBadge } from './c_developmentStatusBadge';
import { c_exportButton } from './c_exportButton';
import { c_gitHubRunPanel } from './c_gitHubRunPanel';
import { apiErrors } from './apiErrors';
import { c_httpClient } from './c_httpClient';
import { c_jiraSyncCell } from './c_jiraSyncCell';
import { c_memberPermissionsPanel } from './c_memberPermissionsPanel';
import { c_mfaBanner } from './c_mfaBanner';
import { c_mfaSettings } from './c_mfaSettings';
import { c_planLimitAlert } from './c_planLimitAlert';
import { c_protectedRoute } from './c_protectedRoute';
import { c_qualityGateResults } from './c_qualityGateResults';
import { c_releaseApprovals } from './c_releaseApprovals';
import { c_testRailSyncCell } from './c_testRailSyncCell';
import { codeReviewDetail } from './codeReviewDetail';
import { codeReviews } from './codeReviews';
import { customization } from './customization';
import { dashboard } from './dashboard';
import { defects } from './defects';
import { deploymentDetail } from './deploymentDetail';
import { deployments } from './deployments';
import { development } from './development';
import { environmentDetail } from './environmentDetail';
import { environments } from './environments';
import { exploratorySessionDetail } from './exploratorySessionDetail';
import { exploratorySessions } from './exploratorySessions';
import { externalTraceability } from './externalTraceability';
import { flakyTestDetail } from './flakyTestDetail';
import { flakyTests } from './flakyTests';
import { risk } from './risk';
import { coverageGaps } from './coverageGaps';
import { history } from './history';
import { qaMetrics } from './qaMetrics';
import { qualitySettings } from './qualitySettings';
import { organizationAnalytics } from './organizationAnalytics';
import { releaseReadiness } from './releaseReadiness';
import { hierarchy } from './hierarchy';
import { importScreen } from './importScreen';
import { integrations } from './integrations';
import { kanban } from './kanban';
import { members } from './members';
import { mockCheckout } from './mockCheckout';
import { noProject } from './noProject';
import { notifications } from './notifications';
import { organizations } from './organizations';
import { printableMatrix } from './printableMatrix';
import { printableRun } from './printableRun';
import { profile } from './profile';
import { projectAccess } from './projectAccess';
import { projects } from './projects';
import { qualityGates } from './qualityGates';
import { releaseDetail } from './releaseDetail';
import { releasePipeline } from './releasePipeline';
import { releases } from './releases';
import { requirementDetail } from './requirementDetail';
import { requirements } from './requirements';
import { runExecution } from './runExecution';
import { sprintDetail } from './sprintDetail';
import { sprints } from './sprints';
import { testCaseEditor } from './testCaseEditor';
import { testCaseHistory } from './testCaseHistory';
import { testCaseReview } from './testCaseReview';
import { testCaseParameters } from './testCaseParameters';
import { testCases } from './testCases';
import { testCycleDetail } from './testCycleDetail';
import { testCyclesSection } from './testCyclesSection';
import { testPlanDetail } from './testPlanDetail';
import { testPlans } from './testPlans';
import { testRuns } from './testRuns';
import { traceability } from './traceability';
import { workItemDetail } from './workItemDetail';
import { workItems } from './workItems';

export const screens: Record<string, string | undefined> = {
  ...apiKeys,
  ...approvalRules,
  ...backlog,
  ...billing,
  ...board,
  ...buildDetail,
  ...builds,
  ...c_attachmentsPanel,
  ...c_billingBanner,
  ...c_billingFormat,
  ...c_charts,
  ...c_coverageLinks,
  ...c_customFieldInputs,
  ...c_developmentStatusBadge,
  ...c_exportButton,
  ...c_gitHubRunPanel,
  ...apiErrors,
  ...c_httpClient,
  ...c_jiraSyncCell,
  ...c_memberPermissionsPanel,
  ...c_mfaBanner,
  ...c_mfaSettings,
  ...c_planLimitAlert,
  ...c_protectedRoute,
  ...c_qualityGateResults,
  ...c_releaseApprovals,
  ...c_testRailSyncCell,
  ...codeReviewDetail,
  ...codeReviews,
  ...customization,
  ...dashboard,
  ...defects,
  ...deploymentDetail,
  ...deployments,
  ...development,
  ...environmentDetail,
  ...environments,
  ...exploratorySessionDetail,
  ...exploratorySessions,
  ...externalTraceability,
  ...flakyTestDetail,
  ...flakyTests,
  ...risk,
  ...coverageGaps,
  ...history,
  ...qaMetrics,
  ...qualitySettings,
  ...organizationAnalytics,
  ...releaseReadiness,
  ...hierarchy,
  ...importScreen,
  ...integrations,
  ...kanban,
  ...members,
  ...mockCheckout,
  ...noProject,
  ...notifications,
  ...organizations,
  ...printableMatrix,
  ...printableRun,
  ...profile,
  ...projectAccess,
  ...projects,
  ...qualityGates,
  ...releaseDetail,
  ...releasePipeline,
  ...releases,
  ...requirementDetail,
  ...requirements,
  ...runExecution,
  ...sprintDetail,
  ...sprints,
  ...testCaseEditor,
  ...testCaseHistory,
  ...testCaseReview,
  ...testCaseParameters,
  ...testCases,
  ...testCycleDetail,
  ...testCyclesSection,
  ...testPlanDetail,
  ...testPlans,
  ...testRuns,
  ...traceability,
  ...workItemDetail,
  ...workItems,
};
