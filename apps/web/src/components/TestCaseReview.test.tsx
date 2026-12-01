import { computeEffectivePermissions } from '@qa-flow-hub/shared';
import type {
  OrganizationRoleName,
  TestCaseDetailView,
  TestCaseReviewStateView,
} from '@qa-flow-hub/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';
import { useProjectPermissions } from './use-project-permissions';
import {
  ReviewBadge,
  ReviewScopeNotice,
  ReviewSettingsCard,
  TestCaseReviewPanel,
} from './TestCaseReview';

vi.mock('../auth/auth-context', () => ({
  useAuth: () => ({ user: { id: 'u_reviewer', fullName: 'Rita Reviewer' } }),
}));

const detail = {
  id: 'case_1',
  projectId: 'proj_1',
  key: 'WEB-C-1',
  title: 'Pay',
  version: 2,
  reviewStatus: 'in_review',
  approvedVersion: 1,
  archivedAt: null,
} as unknown as TestCaseDetailView;

const user = (id: string, fullName: string) => ({ id, fullName, email: `${id}@x.test` });

const inReview: TestCaseReviewStateView = {
  testCaseId: 'case_1',
  reviewStatus: 'in_review',
  currentVersion: 2,
  approvedVersion: 1,
  approvedAt: '2026-11-01T10:00:00Z',
  approvalOutdated: true,
  current: {
    id: 'round_2',
    version: 2,
    status: 'open',
    note: 'Second pass',
    submittedBy: user('u_author', 'Ana Author'),
    submittedAt: '2026-11-30T10:00:00Z',
    closedAt: null,
    approvalMode: 'unanimous',
    requiredApprovals: 1,
    reviewers: [
      {
        user: user('u_reviewer', 'Rita Reviewer'),
        decision: 'pending',
        comment: null,
        decidedAt: null,
        removedAt: null,
      },
    ],
    comments: [],
  },
  history: [],
  policy: {
    reviewRequired: false,
    approvalMode: 'unanimous',
    requiredApprovals: 1,
    selfApproval: 'forbidden',
  },
};
inReview.history = [
  inReview.current!,
  {
    id: 'round_1',
    version: 1,
    status: 'approved',
    note: null,
    submittedBy: user('u_author', 'Ana Author'),
    submittedAt: '2026-10-30T10:00:00Z',
    closedAt: '2026-11-01T10:00:00Z',
    approvalMode: 'unanimous',
    requiredApprovals: 1,
    reviewers: [
      {
        user: user('u_reviewer', 'Rita Reviewer'),
        decision: 'approved',
        comment: 'Fine',
        decidedAt: '2026-11-01T10:00:00Z',
        removedAt: null,
      },
    ],
    comments: [
      {
        id: 'c1',
        author: user('u_t', 'Tom Tester'),
        body: 'Step 2?',
        createdAt: '2026-10-31T10:00:00Z',
      },
    ],
  },
];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stubApi(role: OrganizationRoleName): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/permissions/me')) {
      return json({
        projectId: 'proj_1',
        userId: 'u_reviewer',
        organizationRole: role,
        projectRole: null,
        hasAccess: true,
        effectiveRole: role,
        overrides: [],
        permissions: computeEffectivePermissions(role, []),
      });
    }
    if (url.includes('/test-case-review-settings') && init?.method === 'PUT') {
      return json({ ...JSON.parse(init.body as string), customized: true, updatedAt: 'now' });
    }
    if (url.includes('/test-case-review-settings')) {
      return json({
        projectId: 'proj_1',
        reviewRequired: true,
        approvalMode: 'unanimous',
        requiredApprovals: 1,
        selfApproval: 'forbidden',
        customized: true,
        updatedAt: null,
      });
    }
    if (url.includes('/reviewer-candidates')) return json([user('u_reviewer', 'Rita Reviewer')]);
    if (url.includes('/reviews/current/decision') && init?.method === 'POST') {
      return json({ ...inReview, reviewStatus: 'changes_requested', current: null });
    }
    if (url.includes('/reviews')) return json(inReview);
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function Panel(): React.JSX.Element {
  const { can } = useProjectPermissions('proj_1');
  return <TestCaseReviewPanel detail={detail} can={can} />;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe('Test case review panel', () => {
  it('shows the state, reviewers and history and lets an assigned approver request changes', async () => {
    const fetchMock = stubApi('qa_lead');
    renderScreen(<Panel />);
    expect(await screen.findByText('Reviewed version: v2', { exact: false })).toBeInTheDocument();
    expect(screen.getAllByText('In review').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Newer version than approved (v1)').length).toBeGreaterThan(0);
    expect(screen.getByTestId('case-reviewer-Rita Reviewer')).toHaveTextContent('Pending');
    expect(screen.getByTestId('review-history')).toHaveTextContent('Rita Reviewer: Approved');
    expect(screen.getByTestId('review-history')).toHaveTextContent('Tom Tester: Step 2?');

    const requestChanges = await screen.findByRole('button', { name: 'Request changes' });
    expect(requestChanges).toBeDisabled();
    await userEvent.type(
      screen.getByLabelText('Review comment (required to request changes)'),
      'Add step 3',
    );
    await userEvent.click(requestChanges);
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('/reviews/current/decision'),
      );
      expect(JSON.parse((call?.[1] as RequestInit).body as string)).toEqual({
        decision: 'changes_requested',
        version: 2,
        comment: 'Add step 3',
      });
    });
  });

  it('hides the decision for a tester and renders in Spanish', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('tester');
    renderScreen(<Panel />);
    expect(await screen.findByText('Revisión y aprobación')).toBeInTheDocument();
    expect(await screen.findByText(/Versión revisada: v2/)).toBeInTheDocument();
    expect(screen.getAllByText('En revisión').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Añadir comentario' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar a revisión' })).not.toBeInTheDocument();
  });

  it('badges an outdated approval', () => {
    renderScreen(<ReviewBadge status="draft" currentVersion={3} approvedVersion={2} />);
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('Newer version than approved (v2)')).toBeInTheDocument();
  });

  it('lets a project manager switch the policy to N approvals', async () => {
    const fetchMock = stubApi('project_manager');
    renderScreen(<ReviewSettingsCard projectId="proj_1" />);
    expect(await screen.findByLabelText('Require approved test cases')).toBeChecked();
    await userEvent.selectOptions(screen.getByLabelText('Approval rule'), 'minimum');
    const required = screen.getByLabelText('Required approvals');
    await userEvent.clear(required);
    await userEvent.type(required, '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    expect(await screen.findByText('Review policy saved.')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes('/test-case-review-settings') &&
        (init as RequestInit | undefined)?.method === 'PUT',
    );
    expect(JSON.parse((call?.[1] as RequestInit).body as string)).toMatchObject({
      projectId: 'proj_1',
      reviewRequired: true,
      approvalMode: 'minimum',
      requiredApprovals: 2,
      selfApproval: 'forbidden',
    });
  });

  it('shows the policy read-only to a tester and the scope notice in Spanish', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    stubApi('tester');
    renderScreen(
      <>
        <ReviewSettingsCard projectId="proj_1" />
        <ReviewScopeNotice
          projectId="proj_1"
          cases={[
            { review: { status: 'approved', currentVersion: 2, approvedVersion: 2 } },
            { review: { status: 'draft', currentVersion: 3, approvedVersion: 2 } },
          ]}
        />
      </>,
    );
    expect(await screen.findByLabelText('Exigir casos de prueba aprobados')).toBeDisabled();
    expect(
      screen.getByText('Solo project managers y roles superiores pueden cambiar la política.'),
    ).toBeInTheDocument();
    expect(await screen.findByTestId('review-scope-notice')).toHaveTextContent(
      'La revisión es obligatoria: 1 caso no está aprobado en su versión actual',
    );
  });
});
