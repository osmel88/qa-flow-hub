import { describe, expect, it } from 'vitest';
import { NOTIFICATION_TYPES } from '@qa-flow-hub/shared';
import { escapeHtml, renderEmail, TEMPLATE_KEYS } from './email-templates';

const expiresAt = new Date('2026-10-01T12:30:00.000Z');

describe('email templates', () => {
  it('has a versioned template key for every notification type', () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(TEMPLATE_KEYS[type]).toMatch(new RegExp(`^${type}\\.v\\d+$`));
    }
  });

  it('renders the invitation with the accept link in both bodies and a readable expiry', () => {
    const mail = renderEmail('organization_invitation', {
      organizationName: 'Acme QA',
      inviterName: 'Grace Hopper',
      role: 'qa_lead',
      acceptUrl: 'https://app.local/invitations/accept?token=abc123',
      expiresAt,
    });

    expect(mail.subject).toBe("You're invited to join Acme QA on qa-flow-hub");
    expect(mail.text).toContain('Grace Hopper has invited you');
    expect(mail.text).toContain('as qa lead');
    expect(mail.text).toContain('2026-10-01 12:30 UTC');
    expect(mail.text).toContain('https://app.local/invitations/accept?token=abc123');
    expect(mail.html).toContain('href="https://app.local/invitations/accept?token=abc123"');
    expect(mail.html).toContain('Accept invitation');
  });

  it.each([
    ['en', 'Your Veritest account has been created', 'Hello Ada Lovelace,', 'Sign in'],
    ['es', 'Tu cuenta de Veritest ha sido creada', 'Hola Ada Lovelace:', 'Iniciar sesión'],
    ['pt', 'Your Veritest account has been created', 'Hello Ada Lovelace,', 'Sign in'],
  ])(
    'renders the account-created email in %s (unknown falls back to English)',
    (locale, subject, greeting, action) => {
      const mail = renderEmail('account_created', {
        fullName: 'Ada Lovelace',
        locale,
        loginUrl: 'https://app.local/login',
      });

      expect(mail.subject).toBe(subject);
      expect(mail.text).toContain(greeting);
      expect(mail.text).toContain(`${action}: https://app.local/login`);
      expect(mail.text).toContain('— Veritest');
      expect(mail.html).toContain('href="https://app.local/login"');
      for (const body of [mail.subject, mail.text, mail.html]) {
        expect(body).not.toMatch(/qa-flow-hub|organi[sz]ation|organizaci[oó]n|invit/i);
      }
    },
  );

  describe('simulated invoice paid', () => {
    const paid = {
      recipientName: 'Ada Lovelace',
      organizationName: 'Acme',
      locale: 'en',
      invoiceReference: 'cmj0abc123invoice',
      planName: 'Team',
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-31T00:00:00.000Z',
      amountPaidMinor: 123456,
      currency: 'usd',
      billingUrl: 'https://app.local/billing',
    };

    it.each([
      [
        'en',
        '[Simulation] Veritest invoice cmj0abc123invoice marked as paid',
        'SIMULATION / NOT A TAX INVOICE',
        [
          'Hello Ada Lovelace,',
          'no real payment was charged',
          'Reference (non-fiscal): cmj0abc123invoice',
          'Plan: Team',
          'Period: 2026-12-01 – 2026-12-31',
          'Amount (simulated): 1,234.56 USD',
          'Open billing: https://app.local/billing',
        ],
      ],
      [
        'es',
        '[Simulación] Factura cmj0abc123invoice de Veritest marcada como pagada',
        'SIMULACIÓN / SIN VALIDEZ FISCAL',
        [
          'Hola Ada Lovelace:',
          'no se ha realizado ningún cobro real',
          'Referencia (no fiscal): cmj0abc123invoice',
          'Periodo: 2026-12-01 – 2026-12-31',
          'Importe (simulado): 1.234,56 USD',
          'Abrir facturación: https://app.local/billing',
        ],
      ],
      [
        'pt',
        '[Simulation] Veritest invoice cmj0abc123invoice marked as paid',
        'SIMULATION / NOT A TAX INVOICE',
        ['Hello Ada Lovelace,', 'Amount (simulated): 1,234.56 USD'],
      ],
    ])(
      'renders %s with the notice first (unknown falls back to English)',
      (locale, subject, notice, lines) => {
        const mail = renderEmail('simulated_invoice_paid', { ...paid, locale });
        expect(mail.subject).toBe(subject);
        expect(mail.text.split('\n')[2]).toContain(notice);
        expect(mail.html).toContain(notice);
        for (const line of lines) expect(mail.text).toContain(line);
        expect(mail.text).toContain('— Veritest');
        for (const body of [mail.subject, mail.text, mail.html]) {
          expect(body).not.toMatch(/qa-flow-hub|\bNIF\b|ATCUD|\bVAT\b|\bIVA\b|tax id/i);
        }
      },
    );

    it('prints amounts by currency decimals and a missing period plainly', () => {
      const yen = renderEmail('simulated_invoice_paid', {
        ...paid,
        locale: 'es',
        amountPaidMinor: 4900,
        currency: 'JPY',
        periodStart: '',
        periodEnd: 'not-a-date',
      });
      expect(yen.text).toContain('Importe (simulado): 4.900 JPY');
      expect(yen.text).toContain('Periodo: no indicado');
      const half = renderEmail('simulated_invoice_paid', { ...paid, periodEnd: '' });
      expect(half.text).toContain('Period: 2026-12-01 – …');
    });

    it('escapes every variable in the HTML body', () => {
      const evil = '<img src=x onerror=alert(1)>';
      const mail = renderEmail('simulated_invoice_paid', {
        ...paid,
        recipientName: evil,
        organizationName: evil,
        invoiceReference: evil,
        planName: evil,
        billingUrl: 'https://app.local/billing?a="><script>',
      });
      expect(mail.html).not.toMatch(/<img|<script/);
      expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(mail.html).toContain('href="https://app.local/billing?a=&quot;&gt;&lt;script&gt;"');
      expect(mail.text).toContain(`Hello ${evil},`);
    });
  });

  it('escapes the name in the account-created HTML', () => {
    const mail = renderEmail('account_created', {
      fullName: '<script>x</script>',
      locale: 'es',
      loginUrl: 'https://app.local/login',
    });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).toContain('Si el botón no funciona, copia este enlace:');
  });

  it('renders the security notice without depending on any organization', () => {
    const mail = renderEmail('password_changed', {
      fullName: 'Ada Lovelace',
      changedAt: expiresAt,
      loginUrl: 'https://app.local/login',
    });

    expect(mail.subject).toMatch(/password/i);
    expect(mail.text).toContain('Ada Lovelace');
    expect(mail.text).toContain('2026-10-01 12:30 UTC');
    expect(mail.text).toContain('https://app.local/login');
  });

  it('pluralises the assigned case count', () => {
    const one = renderEmail('test_run_assignment', {
      assigneeName: 'Ada',
      assignedByName: 'Grace',
      organizationName: 'Acme QA',
      projectName: 'Web',
      runName: 'Sprint 12 regression',
      assignedCases: 1,
      runUrl: 'https://app.local/test-runs/run_1',
    });
    const many = renderEmail('test_run_assignment', {
      assigneeName: 'Ada',
      assignedByName: 'Grace',
      organizationName: 'Acme QA',
      projectName: 'Web',
      runName: 'Sprint 12 regression',
      assignedCases: 3,
      runUrl: 'https://app.local/test-runs/run_1',
    });

    expect(one.text).toContain('1 test case');
    expect(one.text).not.toContain('1 test cases');
    expect(many.text).toContain('3 test cases');
    expect(many.subject).toContain('Sprint 12 regression');
  });

  it('names the defect and severity for an assignment, and the transition for a status change', () => {
    const assigned = renderEmail('defect_assignment', {
      assigneeName: 'Ada',
      assignedByName: 'Grace',
      organizationName: 'Acme QA',
      projectName: 'Web',
      defectTitle: 'Checkout total is wrong',
      severity: 'critical',
      defectUrl: 'https://app.local/defects/d_1',
    });
    const moved = renderEmail('defect_status_changed', {
      recipientName: 'Ada',
      changedByName: 'Grace',
      organizationName: 'Acme QA',
      projectName: 'Web',
      defectTitle: 'Checkout total is wrong',
      fromStatus: 'in_progress',
      toStatus: 'resolved',
      defectUrl: 'https://app.local/defects/d_1',
    });

    expect(assigned.subject).toContain('Checkout total is wrong');
    expect(assigned.text).toContain('critical');
    expect(moved.text).toContain('in progress');
    expect(moved.text).toContain('resolved');
    expect(moved.html).toContain('href="https://app.local/defects/d_1"');
  });

  it('escapes every variable in the HTML body but leaves the plain text untouched', () => {
    const mail = renderEmail('defect_assignment', {
      assigneeName: 'Ada',
      assignedByName: 'Grace',
      organizationName: 'Acme <script>alert(1)</script>',
      projectName: 'Web',
      defectTitle: 'Tom & Jerry "quoted"',
      severity: 'major',
      defectUrl: 'https://app.local/defects/d_1',
    });

    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).toContain('Tom &amp; Jerry &quot;quoted&quot;');
    expect(mail.text).toContain('Tom & Jerry "quoted"');
    expect(escapeHtml(`<a href='x'>&</a>`)).toBe('&lt;a href=&#39;x&#39;&gt;&amp;&lt;/a&gt;');
  });

  it('renders the three test case review emails with the case link', () => {
    const vars = {
      recipientName: 'Ada',
      actorName: 'Grace',
      organizationName: 'Acme',
      projectName: 'Shop',
      caseTitle: 'SHOP-C-1 — Pay',
      version: 2,
      comment: 'Add <step> 3',
      caseUrl: 'https://app.local/test-cases/c1',
    };
    const requested = renderEmail('test_case_review_requested', { ...vars, comment: '' });
    expect(requested.subject).toBe('[Shop] Review requested: SHOP-C-1 — Pay (version 2)');
    expect(requested.text).toContain('Grace asked you to review version 2');
    const changes = renderEmail('test_case_review_changes_requested', vars);
    expect(changes.text).toContain('Comment: Add <step> 3');
    expect(changes.html).toContain('Add &lt;step&gt; 3');
    const approved = renderEmail('test_case_review_approved', vars);
    expect(approved.subject).toBe('[Shop] Approved: SHOP-C-1 — Pay (version 2)');
    expect(approved.html).toContain('href="https://app.local/test-cases/c1"');
  });

  describe('quality alerts (S8-F5)', () => {
    const base = { recipientName: 'Ada', organizationName: 'Acme', projectName: 'Website' };

    it('renders a critical gap with its entity, type, reason and link', () => {
      const mail = renderEmail('coverage_gap_critical_opened', {
        ...base,
        gapType: 'critical_risk_uncovered',
        entityLabel: 'REQ-1 — Login',
        reason: 'no linked test cases',
        occurrence: 'escalated',
        detectedAt: expiresAt,
        gapsUrl: 'https://app.local/coverage-gaps?severity=critical',
      });
      expect(mail.subject).toBe('[Website] Critical coverage gap: REQ-1 — Login');
      expect(mail.text).toContain('A coverage gap became critical in Acme / Website');
      expect(mail.text).toContain('critical risk uncovered');
      expect(mail.text).toContain('2026-10-01 12:30 UTC');
      expect(mail.html).toContain('href="https://app.local/coverage-gaps?severity=critical"');
    });

    it('renders an expiring acceptance with its author and date', () => {
      const mail = renderEmail('coverage_gap_acceptance_expiring', {
        ...base,
        gapType: 'requirement_uncovered',
        entityLabel: 'REQ-2 — Export',
        acceptedByName: 'Grace',
        expiresAt,
        gapsUrl: 'https://app.local/coverage-gaps',
      });
      expect(mail.subject).toContain('Gap acceptance expires 2026-10-01 12:30 UTC');
      expect(mail.text).toContain('accepted by Grace');
    });

    it('renders a readiness degradation with both decisions and the findings', () => {
      const mail = renderEmail('release_readiness_degraded', {
        ...base,
        releaseName: 'R1 (1.0)',
        fromDecision: 'go',
        toDecision: 'no_go',
        findings: 'A required quality gate failed',
        capturedAt: expiresAt,
        releaseUrl: 'https://app.local/releases/rel_1',
      });
      expect(mail.subject).toBe('[Website] Release R1 (1.0) readiness: GO → NO-GO');
      expect(mail.text).toContain('Main findings: A required quality gate failed');
    });

    it('words a stale review for the reviewer and the submitter', () => {
      const vars = {
        ...base,
        caseTitle: 'TC-1 — Checkout',
        version: 2,
        daysOpen: 6,
        caseUrl: 'https://app.local/test-cases/tc_1',
      };
      const reviewer = renderEmail('test_case_review_stale', { ...vars, role: 'reviewer' });
      const submitter = renderEmail('test_case_review_stale', { ...vars, role: 'submitter' });
      expect(reviewer.subject).toBe(
        '[Website] Review open for 6 days: TC-1 — Checkout (version 2)',
      );
      expect(reviewer.text).toContain('still waits for your decision');
      expect(submitter.text).toContain('The review you requested');
    });
  });
});
