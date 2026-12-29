import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLAN_CATALOG } from '@qa-flow-hub/shared';
import type { BillingOverviewView, OrganizationRoleName } from '@qa-flow-hub/shared';
import { LOCALE_STORAGE_KEY } from '../i18n/locales';
import { renderScreen } from '../test/render';

const GB = 1024 ** 3;

const overview = (overrides: Partial<BillingOverviewView> = {}): BillingOverviewView => ({
  effectivePlan: 'team',
  reason: 'trial',
  until: '2026-10-25T00:00:00.000Z',
  subscription: {
    plan: 'team',
    status: 'trialing',
    provider: 'mock',
    trialEndsAt: '2026-10-25T00:00:00.000Z',
    currentPeriodStart: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    pastDueSince: null,
    canceledAt: null,
  },
  limits: PLAN_CATALOG.team.limits,
  usage: { projects: 21, members: 3, storage: GB / 2 },
  overLimit: [],
  plans: Object.values(PLAN_CATALOG),
  provider: 'mock',
  ...overrides,
});

function renderAs(role: OrganizationRoleName, organizationId = 'org_1'): void {
  vi.doMock('../auth/auth-context', () => ({
    useAuth: () => ({
      user: { id: 'u_1', email: 'me@example.test', fullName: 'Me', avatarUrl: null },
      activeOrganization: { id: organizationId, name: 'Acme', slug: 'acme', role },
    }),
  }));
}

function stubApi(
  view: BillingOverviewView | (() => BillingOverviewView),
  invoices: Response | (() => Response) = () =>
    new Response(
      JSON.stringify({ data: [], meta: { total: 0, page: 1, pageSize: 10, totalPages: 0 } }),
    ),
): ReturnType<typeof vi.fn> {
  const fetch = vi.fn(async (input: unknown) => {
    if (String(input).includes('/billing/invoices')) {
      return typeof invoices === 'function' ? invoices() : invoices;
    }
    return new Response(JSON.stringify(typeof view === 'function' ? view() : view), {
      status: 200,
    });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('../auth/auth-context');
});

describe('BillingPage', () => {
  it('shows an owner the trial, the meters and the plan controls', async () => {
    stubApi(overview());
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    expect(await screen.findByTestId('billing-summary')).toHaveTextContent(/Trial of Team until/);
    expect(screen.getByTestId('usage-projects')).toHaveTextContent('21 / 25');
    expect(screen.getByTestId('usage-projects')).toHaveTextContent('Approaching the limit');
    expect(screen.getByTestId('usage-storage')).toHaveTextContent('512.0 MB / 50 GB');
    expect(screen.getByRole('button', { name: 'Upgrade to Business' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'End trial' })).toBeEnabled();
    expect(await screen.findByText('No invoices yet.')).toBeInTheDocument();
  });

  it('lets an admin read billing without any control to change it', async () => {
    stubApi(overview());
    renderAs('organization_admin');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    expect(await screen.findByTestId('billing-summary')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|End trial|Cancel/ })).toBeNull();
    expect(screen.getByText(/Only owners can change the plan/)).toBeInTheDocument();
  });

  it('does not even ask the API for other roles', async () => {
    const fetch = stubApi(overview());
    renderAs('qa_lead');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    expect(screen.getByText(/Only organization owners and admins/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('explains the grace period and usage above the plan, without hiding anything', async () => {
    stubApi(
      overview({
        effectivePlan: 'free',
        reason: 'past_due_expired',
        limits: PLAN_CATALOG.free.limits,
        usage: { projects: 5, members: 2, storage: 0 },
        overLimit: ['projects'],
      }),
    );
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    expect(await screen.findByTestId('billing-summary')).toHaveTextContent(
      /grace period .* has ended/,
    );
    expect(screen.getByTestId('usage-projects')).toHaveTextContent('5 / 3');
    expect(screen.getByTestId('usage-projects')).toHaveTextContent('Over the limit');
    expect(screen.getByText(/Nothing is deleted or hidden/)).toBeInTheDocument();
  });

  it('lists invoices and reports an invoice failure on its own', async () => {
    stubApi(
      overview(),
      () =>
        new Response(
          JSON.stringify({
            error: { code: 'INTERNAL_ERROR', message: 'Invoices are unavailable' },
          }),
          { status: 500 },
        ),
    );
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    expect(await screen.findByText('Invoices are unavailable')).toBeInTheDocument();
    expect(screen.getByTestId('billing-summary')).toBeInTheDocument();
  });

  it('never shows the previous organization’s billing after a tenant switch', async () => {
    let current = overview({ usage: { projects: 21, members: 3, storage: 0 } });
    stubApi(() => current);
    renderAs('organization_owner', 'org_a');
    const { BillingPage } = await import('./BillingPage');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <BillingPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId('usage-projects')).toHaveTextContent('21 / 25');

    vi.resetModules();
    vi.doUnmock('../auth/auth-context');
    current = overview({ usage: { projects: 2, members: 1, storage: 0 } });
    renderAs('organization_owner', 'org_b');
    const { BillingPage: Next } = await import('./BillingPage');
    view.rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Next key="org_b" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('21 / 25')).toBeNull();
    expect(await screen.findByTestId('usage-projects')).toHaveTextContent('2 / 25');
    expect(client.getQueryData(['billing', 'org_a'])).toBeDefined();
    expect(client.getQueryData(['billing', 'org_b'])).toBeDefined();
  });
});

describe('BillingPage invoice PDF', () => {
  const invoice = (id: string, number: string, status: 'paid' | 'open') => ({
    id,
    number,
    status,
    plan: 'team',
    amountDueCents: 4900,
    amountPaidCents: status === 'paid' ? 4900 : 0,
    currency: 'usd',
    periodStart: null,
    periodEnd: null,
    hostedUrl: null,
    issuedAt: '2026-12-01T10:00:00.000Z',
  });
  const list = (items: unknown[]) =>
    new Response(
      JSON.stringify({
        data: items,
        meta: { total: items.length, page: 1, pageSize: 10, totalPages: 1 },
      }),
    );
  const pdfResponse = (
    disposition = `attachment; filename="veritest-simulated-invoice-inv_1.pdf"; filename*=UTF-8''veritest-simulated-invoice-inv_1.pdf`,
    type = 'application/pdf',
  ) =>
    new Response(new Blob(['%PDF-1.4 fake'], { type }), {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Disposition': disposition },
    });

  function stubPdfApi(
    pdf: (url: string) => Response | Promise<Response>,
    view: BillingOverviewView = overview(),
    items: unknown[] = [
      invoice('inv_1', 'MOCK-000001', 'paid'),
      invoice('inv_2', 'MOCK-000002', 'open'),
    ],
  ): ReturnType<typeof vi.fn> {
    const fetch = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/pdf')) return pdf(url);
      if (url.includes('/auth/refresh')) return new Response('{}', { status: 401 });
      if (url.includes('/billing/invoices')) return list(items);
      return new Response(JSON.stringify(view), { status: 200 });
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  const pdfCalls = (fetch: ReturnType<typeof vi.fn>): string[] =>
    fetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/pdf'));

  function stubDownload() {
    const created: Blob[] = [];
    const revoked: string[] = [];
    const names: string[] = [];
    URL.createObjectURL = (blob: Blob): string => {
      created.push(blob);
      return 'blob:local-1';
    };
    URL.revokeObjectURL = (url: string): void => {
      revoked.push(url);
    };
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    return { created, revoked, names };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    // jsdom has neither; saveBlob still revokes after the test, so leave harmless stand-ins.
    URL.createObjectURL = (): string => 'blob:unused';
    URL.revokeObjectURL = (): void => undefined;
    localStorage.clear();
  });

  it('downloads the PDF of one invoice in English with the server file name, then frees the URL', async () => {
    const fetch = stubPdfApi(() => pdfResponse());
    const { created, revoked, names } = stubDownload();
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    const button = await screen.findByRole('button', {
      name: 'Download PDF of invoice MOCK-000001 (simulation, not a tax invoice)',
    });
    expect(screen.getAllByRole('button', { name: /Download PDF of invoice/ })).toHaveLength(2);
    fireEvent.click(button);

    await waitFor(() => expect(names).toEqual(['veritest-simulated-invoice-inv_1.pdf']));
    expect(pdfCalls(fetch)).toEqual(['/api/v1/billing/invoices/inv_1/pdf?locale=en']);
    expect(created[0]?.type).toBe('application/pdf');
    await waitFor(() => expect(revoked).toEqual(['blob:local-1']), { timeout: 2000 });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks in Spanish and falls back to a stable name when the header is unusable', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
    const fetch = stubPdfApi(() => pdfResponse('attachment; filename="../../etc/passwd"'));
    const { names } = stubDownload();
    renderAs('organization_admin');
    const { BillingPage } = await import('./BillingPage');
    const { renderScreen: renderLocalized } = await import('../test/render');
    renderLocalized(<BillingPage />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Descargar PDF de la factura MOCK-000002 (simulación, sin validez fiscal)',
      }),
    );
    await waitFor(() => expect(names).toEqual(['veritest-simulated-invoice-inv_2.pdf']));
    expect(pdfCalls(fetch)).toEqual(['/api/v1/billing/invoices/inv_2/pdf?locale=es']);
    expect(screen.getByRole('columnheader', { name: 'Documento' })).toBeInTheDocument();
  });

  it('sends one request per click while a download is running, per invoice', async () => {
    let release: (response: Response) => void = () => undefined;
    const fetch = stubPdfApi(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { names } = stubDownload();
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    const button = await screen.findByRole('button', { name: /invoice MOCK-000001/ });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveTextContent('Downloading…');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /invoice MOCK-000002/ })).toBeEnabled();
    release(pdfResponse());

    await waitFor(() => expect(names).toHaveLength(1));
    expect(pdfCalls(fetch)).toHaveLength(1);
    await waitFor(() => expect(button).toBeEnabled());
  });

  it.each([
    [401, 'Your session has expired. Sign in again to download the PDF.'],
    [403, 'Your role cannot download invoices.'],
    [404, 'This invoice has no PDF available.'],
    [500, 'The PDF could not be downloaded. Try again.'],
  ])('explains a %i on that invoice only, without the server message', async (status, text) => {
    stubPdfApi(
      () =>
        new Response(
          JSON.stringify({ error: { code: 'X', message: 'secret detail inv_1 org_1' } }),
          { status },
        ),
    );
    const { names } = stubDownload();
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    fireEvent.click(await screen.findByRole('button', { name: /invoice MOCK-000001/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
    expect(names).toEqual([]);
  });

  it('refuses a response that is not a PDF', async () => {
    stubPdfApi(() => pdfResponse(undefined, 'text/html'));
    const { created, names } = stubDownload();
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    renderScreen(<BillingPage />);

    fireEvent.click(await screen.findByRole('button', { name: /invoice MOCK-000001/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The PDF could not be downloaded. Try again.',
    );
    expect(names).toEqual([]);
    expect(created).toEqual([]);
  });

  it('shows no download for another provider or an empty history', async () => {
    stubPdfApi(() => pdfResponse(), overview({ provider: 'stripe' }));
    renderAs('organization_owner');
    const { BillingPage } = await import('./BillingPage');
    const { unmount } = renderScreen(<BillingPage />);
    expect(await screen.findByText('MOCK-000001')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Download PDF/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Document' })).not.toBeInTheDocument();
    unmount();

    stubPdfApi(() => pdfResponse(), overview(), []);
    renderScreen(<BillingPage />);
    expect(await screen.findByText('No invoices yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Download PDF/ })).not.toBeInTheDocument();
  });

  it('builds safe file names', async () => {
    const { safePdfFileName } = await import('./BillingPage');
    expect(safePdfFileName('veritest-simulated-invoice-a1.pdf', 'a1')).toBe(
      'veritest-simulated-invoice-a1.pdf',
    );
    expect(safePdfFileName('in voice<>.pdf', 'a1')).toBe('in_voice_.pdf');
    expect(safePdfFileName('report.exe', 'a1')).toBe('veritest-simulated-invoice-a1.pdf');
    expect(safePdfFileName(null, '../x/y')).toBe('veritest-simulated-invoice-x_y.pdf');
    expect(safePdfFileName('.hidden.pdf', '')).toBe('hidden.pdf');
    expect(safePdfFileName(null, '')).toBe('veritest-simulated-invoice-invoice.pdf');
  });
});

describe('PlanLimitAlert', () => {
  it('turns a 402 into an explanation with the way out, and ignores other errors', async () => {
    const { PlanLimitAlert } = await import('../components/PlanLimitAlert');
    const { ApiError } = await import('../api/http-client');
    renderScreen(
      <>
        <PlanLimitAlert
          error={
            new ApiError(402, 'PLAN_LIMIT_REACHED', 'The free plan allows 3 projects; 3 in use')
          }
        />
        <PlanLimitAlert error={new ApiError(403, 'FORBIDDEN', 'No')} />
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      /3 projects; 3 in use\. Nothing existing was removed/,
    );
    expect(screen.getByRole('link', { name: 'See plans and usage' })).toHaveAttribute(
      'href',
      '/billing',
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
