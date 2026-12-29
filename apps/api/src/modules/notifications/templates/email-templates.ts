import type { NotificationType } from '@qa-flow-hub/shared';
import { formatMinorUnits } from '../../billing/invoice-pdf';

/**
 * Typed email templates.
 *
 * A template is a pure function from typed variables to a rendered message.
 * It knows nothing about who the recipient is, why the mail is being sent or
 * which provider carries it; that is what makes it testable with a single
 * `expect` and reusable when a second channel (in-app, Slack) arrives.
 *
 * Every string variable is HTML-escaped before it reaches the HTML body. The
 * plain-text body is the source of truth: a client that strips HTML must lose
 * nothing but the styling.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface OrganizationInvitationVars {
  organizationName: string;
  inviterName: string;
  role: string;
  /** Complete acceptance URL, token included. Rendered into the body, never logged. */
  acceptUrl: string;
  expiresAt: Date;
}

export interface PasswordResetVars {
  fullName: string;
  /** Carries the single-use token; never logged, cleared from the row once sent. */
  resetUrl: string;
  expiresAt: Date;
}

export interface AccountCreatedVars {
  fullName: string;
  /** `en` or `es`; anything else renders in English. */
  locale: string;
  loginUrl: string;
}

/** A paid mock invoice. Simulation only: no tax document, no real charge. */
export interface SimulatedInvoicePaidVars {
  recipientName: string;
  organizationName: string;
  /** `en` or `es`; anything else renders in English. */
  locale: string;
  /** `Invoice.id`: stable and non-fiscal (the mock number restarts with the process). */
  invoiceReference: string;
  planName: string;
  /** ISO dates as persisted, or `''` when the invoice has no period. */
  periodStart: string;
  periodEnd: string;
  /** Integer minor units, as persisted. */
  amountPaidMinor: number;
  currency: string;
  billingUrl: string;
}

export interface PasswordChangedVars {
  fullName: string;
  changedAt: Date;
  /** Where the recipient can react if it was not them. */
  loginUrl: string;
}

export interface TestRunAssignmentVars {
  assigneeName: string;
  assignedByName: string;
  organizationName: string;
  projectName: string;
  runName: string;
  /** How many cases this operation put on the recipient's plate. */
  assignedCases: number;
  runUrl: string;
}

export interface DefectAssignmentVars {
  assigneeName: string;
  assignedByName: string;
  organizationName: string;
  projectName: string;
  defectTitle: string;
  severity: string;
  defectUrl: string;
}

export interface DefectStatusChangedVars {
  recipientName: string;
  changedByName: string;
  organizationName: string;
  projectName: string;
  defectTitle: string;
  fromStatus: string;
  toStatus: string;
  defectUrl: string;
}

export interface TestRunFailedVars {
  recipientName: string;
  completedByName: string;
  organizationName: string;
  projectName: string;
  runName: string;
  failedCases: number;
  blockedCases: number;
  totalCases: number;
  runUrl: string;
}

/** Test case review notifications (S7-F10 debt); one shape for the three types. */
export interface TestCaseReviewVars {
  recipientName: string;
  actorName: string;
  organizationName: string;
  projectName: string;
  caseTitle: string;
  version: number;
  comment: string;
  caseUrl: string;
}

/** S8-F5: a critical coverage gap opened, escalated, or lost its acceptance. */
export interface CoverageGapCriticalVars {
  recipientName: string;
  organizationName: string;
  projectName: string;
  gapType: string;
  /** `KEY — title` of the requirement, work item or test case. */
  entityLabel: string;
  reason: string;
  /** `opened`, `escalated` or `acceptance_expired`. */
  occurrence: string;
  detectedAt: Date;
  gapsUrl: string;
}

/** S8-F5: an active gap acceptance expires soon. */
export interface GapAcceptanceExpiringVars {
  recipientName: string;
  organizationName: string;
  projectName: string;
  gapType: string;
  entityLabel: string;
  acceptedByName: string;
  expiresAt: Date;
  gapsUrl: string;
}

/** S8-F5: the readiness decision of an open release got worse. */
export interface ReleaseReadinessDegradedVars {
  recipientName: string;
  organizationName: string;
  projectName: string;
  releaseName: string;
  fromDecision: string;
  toDecision: string;
  /** Up to three blocker/warning sentences, `; `-separated; empty when none. */
  findings: string;
  capturedAt: Date;
  releaseUrl: string;
}

/** S8-F5: a review round has been open longer than the project allows. */
export interface TestCaseReviewStaleVars {
  recipientName: string;
  organizationName: string;
  projectName: string;
  caseTitle: string;
  version: number;
  daysOpen: number;
  /** `reviewer` or `submitter`. */
  role: string;
  caseUrl: string;
}

export interface EmailTemplateVars {
  organization_invitation: OrganizationInvitationVars;
  password_changed: PasswordChangedVars;
  password_reset: PasswordResetVars;
  account_created: AccountCreatedVars;
  test_run_assignment: TestRunAssignmentVars;
  defect_assignment: DefectAssignmentVars;
  defect_status_changed: DefectStatusChangedVars;
  test_run_failed: TestRunFailedVars;
  test_case_review_requested: TestCaseReviewVars;
  test_case_review_changes_requested: TestCaseReviewVars;
  test_case_review_approved: TestCaseReviewVars;
  coverage_gap_critical_opened: CoverageGapCriticalVars;
  coverage_gap_acceptance_expiring: GapAcceptanceExpiringVars;
  release_readiness_degraded: ReleaseReadinessDegradedVars;
  test_case_review_stale: TestCaseReviewStaleVars;
  simulated_invoice_paid: SimulatedInvoicePaidVars;
}

/**
 * Bumped when the wording of a template changes in a way an operator may need
 * to tell apart in the ledger ("which version did this user receive?").
 */
export const TEMPLATE_KEYS: Record<NotificationType, string> = {
  organization_invitation: 'organization_invitation.v1',
  password_changed: 'password_changed.v1',
  password_reset: 'password_reset.v1',
  account_created: 'account_created.v1',
  test_run_assignment: 'test_run_assignment.v1',
  defect_assignment: 'defect_assignment.v1',
  defect_status_changed: 'defect_status_changed.v1',
  test_run_failed: 'test_run_failed.v1',
  test_case_review_requested: 'test_case_review_requested.v1',
  test_case_review_changes_requested: 'test_case_review_changes_requested.v1',
  test_case_review_approved: 'test_case_review_approved.v1',
  coverage_gap_critical_opened: 'coverage_gap_critical_opened.v1',
  coverage_gap_acceptance_expiring: 'coverage_gap_acceptance_expiring.v1',
  release_readiness_degraded: 'release_readiness_degraded.v1',
  test_case_review_stale: 'test_case_review_stale.v1',
  simulated_invoice_paid: 'simulated_invoice_paid.v1',
};

const PRODUCT = 'qa-flow-hub';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function humanize(value: string): string {
  return value.replaceAll('_', ' ');
}

const DECISION_LABELS: Record<string, string> = {
  go: 'GO',
  go_with_risks: 'GO WITH RISKS',
  no_go: 'NO-GO',
  insufficient_data: 'INSUFFICIENT DATA',
};

function decisionLabel(value: string): string {
  return DECISION_LABELS[value] ?? humanize(value);
}

const GAP_OCCURRENCE: Record<string, string> = {
  opened: 'A new critical coverage gap was detected',
  escalated: 'A coverage gap became critical',
  acceptance_expired: 'The acceptance of a critical coverage gap expired and the gap is open again',
};

function formatDate(value: Date): string {
  return value.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

interface LayoutInput {
  title: string;
  greeting: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer: string;
  /** Sign-off line and fallback-link hint; default to the English `qa-flow-hub` ones. */
  signature?: string;
  copyLinkHint?: string;
}

/**
 * One layout for every message. The text version is built from the same
 * parts, so the two bodies cannot drift apart.
 */
function layout(input: LayoutInput): { text: string; html: string } {
  const textLines = [input.greeting, '', ...input.paragraphs.flatMap((p) => [p, ''])];
  if (input.action !== undefined) {
    textLines.push(`${input.action.label}: ${input.action.url}`, '');
  }
  textLines.push(`— ${input.signature ?? PRODUCT}`, '', input.footer);

  const htmlParagraphs = input.paragraphs
    .map((p) => `<p style="margin:0 0 12px 0;">${escapeHtml(p)}</p>`)
    .join('\n      ');
  const htmlAction =
    input.action === undefined
      ? ''
      : `<p style="margin:20px 0;">
        <a href="${escapeHtml(input.action.url)}" style="background:#1d4ed8;color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block;">${escapeHtml(input.action.label)}</a>
      </p>
      <p style="margin:0 0 12px 0;color:#6b7280;font-size:12px;">${escapeHtml(input.copyLinkHint ?? 'If the button does not work, copy this link:')} ${escapeHtml(input.action.url)}</p>`;

  const html = `<!doctype html>
<html>
  <body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f3f4f6;margin:0;padding:24px;color:#111827;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px;">
      <h1 style="font-size:18px;margin:0 0 16px 0;">${escapeHtml(input.title)}</h1>
      <p style="margin:0 0 12px 0;">${escapeHtml(input.greeting)}</p>
      ${htmlParagraphs}
      ${htmlAction}
      <p style="margin:24px 0 0 0;color:#6b7280;font-size:12px;">${escapeHtml(input.footer)}</p>
    </div>
  </body>
</html>`;

  return { text: textLines.join('\n'), html };
}

const NO_REPLY = 'This message was sent automatically by qa-flow-hub; replies are not monitored.';

/** The product name the account-created email carries (the Web's `BRANDING.name`). */
const BRAND = 'Veritest';

const ACCOUNT_CREATED_COPY = {
  en: {
    subject: `Your ${BRAND} account has been created`,
    greeting: (name: string) => `Hello ${name},`,
    paragraphs: [
      `Your ${BRAND} account for this email address has been created. You can sign in at any time.`,
      'If you did not create this account, you can ignore this message.',
    ],
    action: 'Sign in',
    copyLinkHint: 'If the button does not work, copy this link:',
    footer: `This message was sent automatically by ${BRAND}; replies are not monitored.`,
  },
  es: {
    subject: `Tu cuenta de ${BRAND} ha sido creada`,
    greeting: (name: string) => `Hola ${name}:`,
    paragraphs: [
      `Se ha creado tu cuenta de ${BRAND} con esta dirección de correo. Puedes iniciar sesión cuando quieras.`,
      'Si no has creado esta cuenta, puedes ignorar este mensaje.',
    ],
    action: 'Iniciar sesión',
    copyLinkHint: 'Si el botón no funciona, copia este enlace:',
    footer: `Este mensaje lo envía ${BRAND} automáticamente; las respuestas no se leen.`,
  },
} as const;

const SIMULATED_INVOICE_COPY = {
  en: {
    title: 'SIMULATION / NOT A TAX INVOICE',
    subject: (reference: string) => `[Simulation] ${BRAND} invoice ${reference} marked as paid`,
    greeting: (name: string) => `Hello ${name},`,
    notice:
      'SIMULATION / NOT A TAX INVOICE. This invoice comes from the simulated billing mode: no real payment was charged and it has no tax validity.',
    summary: (organization: string) =>
      `A simulated invoice of the organization "${organization}" has been marked as paid.`,
    reference: 'Reference (non-fiscal)',
    plan: 'Plan',
    period: 'Period',
    amount: 'Amount (simulated)',
    noPeriod: 'not specified',
    action: 'Open billing',
    copyLinkHint: 'If the button does not work, copy this link:',
    footer: `This message was sent automatically by ${BRAND}; replies are not monitored.`,
  },
  es: {
    title: 'SIMULACIÓN / SIN VALIDEZ FISCAL',
    subject: (reference: string) =>
      `[Simulación] Factura ${reference} de ${BRAND} marcada como pagada`,
    greeting: (name: string) => `Hola ${name}:`,
    notice:
      'SIMULACIÓN / SIN VALIDEZ FISCAL. Esta factura procede del modo de facturación simulada: no se ha realizado ningún cobro real y no tiene validez fiscal.',
    summary: (organization: string) =>
      `Una factura simulada de la organización «${organization}» se ha marcado como pagada.`,
    reference: 'Referencia (no fiscal)',
    plan: 'Plan',
    period: 'Periodo',
    amount: 'Importe (simulado)',
    noPeriod: 'no indicado',
    action: 'Abrir facturación',
    copyLinkHint: 'Si el botón no funciona, copia este enlace:',
    footer: `Este mensaje lo envía ${BRAND} automáticamente; las respuestas no se leen.`,
  },
} as const;

/** `YYYY-MM-DD` of a persisted ISO date, or `''` when absent or not a date. */
function isoDay(value: string): string {
  const time = Date.parse(value);
  return value === '' || Number.isNaN(time) ? '' : new Date(time).toISOString().slice(0, 10);
}

export const emailTemplates: {
  [T in NotificationType]: (vars: EmailTemplateVars[T]) => RenderedEmail;
} = {
  organization_invitation: (vars) => {
    const subject = `You're invited to join ${vars.organizationName} on ${PRODUCT}`;
    return {
      subject,
      ...layout({
        title: subject,
        greeting: 'Hello,',
        paragraphs: [
          `${vars.inviterName} has invited you to join the organization "${vars.organizationName}" as ${humanize(vars.role)}.`,
          `This invitation expires on ${formatDate(vars.expiresAt)}. If you were not expecting it, you can ignore this message.`,
        ],
        action: { label: 'Accept invitation', url: vars.acceptUrl },
        footer: NO_REPLY,
      }),
    };
  },

  password_changed: (vars) => {
    const subject = `Your ${PRODUCT} password was changed`;
    return {
      subject,
      ...layout({
        title: subject,
        greeting: `Hello ${vars.fullName},`,
        paragraphs: [
          `The password of your account was changed on ${formatDate(vars.changedAt)}. Every other session has been signed out.`,
          'If this was you, no action is needed. If it was not, sign in with your new credentials as soon as possible and contact your organization owner.',
        ],
        action: { label: 'Sign in', url: vars.loginUrl },
        footer: NO_REPLY,
      }),
    };
  },

  // Confirms the account only: not an email-ownership check, and silent about
  // organizations, since joining one through an invitation may have failed.
  account_created: (vars) => {
    const copy = vars.locale === 'es' ? ACCOUNT_CREATED_COPY.es : ACCOUNT_CREATED_COPY.en;
    return {
      subject: copy.subject,
      ...layout({
        title: copy.subject,
        greeting: copy.greeting(vars.fullName),
        paragraphs: [...copy.paragraphs],
        action: { label: copy.action, url: vars.loginUrl },
        footer: copy.footer,
        signature: BRAND,
        copyLinkHint: copy.copyLinkHint,
      }),
    };
  },

  // Simulated billing only: says so first, claims no charge, and prints no tax
  // data (no tax ids, no VAT, no fiscal number), only what the invoice stores.
  simulated_invoice_paid: (vars) => {
    const locale = vars.locale === 'es' ? 'es' : 'en';
    const copy = SIMULATED_INVOICE_COPY[locale];
    const start = isoDay(vars.periodStart);
    const end = isoDay(vars.periodEnd);
    const period = start === '' && end === '' ? copy.noPeriod : `${start || '…'} – ${end || '…'}`;
    return {
      subject: copy.subject(vars.invoiceReference),
      ...layout({
        title: copy.title,
        greeting: copy.greeting(vars.recipientName),
        paragraphs: [
          copy.notice,
          copy.summary(vars.organizationName),
          `${copy.reference}: ${vars.invoiceReference}`,
          `${copy.plan}: ${vars.planName}`,
          `${copy.period}: ${period}`,
          `${copy.amount}: ${formatMinorUnits(vars.amountPaidMinor, vars.currency, locale)}`,
        ],
        action: { label: copy.action, url: vars.billingUrl },
        footer: copy.footer,
        signature: BRAND,
        copyLinkHint: copy.copyLinkHint,
      }),
    };
  },

  password_reset: (vars) => {
    const subject = `Reset your ${PRODUCT} password`;
    return {
      subject,
      ...layout({
        title: subject,
        greeting: `Hello ${vars.fullName},`,
        paragraphs: [
          `Somebody asked to reset the password of your account. The link below works once and expires on ${formatDate(vars.expiresAt)}.`,
          'If it was not you, ignore this message: your password stays the same.',
        ],
        action: { label: 'Choose a new password', url: vars.resetUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_run_assignment: (vars) => {
    const cases = vars.assignedCases === 1 ? '1 test case' : `${vars.assignedCases} test cases`;
    const subject = `[${vars.projectName}] ${cases} assigned to you in "${vars.runName}"`;
    return {
      subject,
      ...layout({
        title: 'New test run assignment',
        greeting: `Hello ${vars.assigneeName},`,
        paragraphs: [
          `${vars.assignedByName} assigned you ${cases} in the test run "${vars.runName}" (${vars.organizationName} / ${vars.projectName}).`,
        ],
        action: { label: 'Open test run', url: vars.runUrl },
        footer: NO_REPLY,
      }),
    };
  },

  defect_assignment: (vars) => {
    const subject = `[${vars.projectName}] Defect assigned to you: ${vars.defectTitle}`;
    return {
      subject,
      ...layout({
        title: 'New defect assignment',
        greeting: `Hello ${vars.assigneeName},`,
        paragraphs: [
          `${vars.assignedByName} assigned you the defect "${vars.defectTitle}" (severity: ${humanize(vars.severity)}) in ${vars.organizationName} / ${vars.projectName}.`,
        ],
        action: { label: 'Open defect', url: vars.defectUrl },
        footer: NO_REPLY,
      }),
    };
  },

  defect_status_changed: (vars) => {
    const subject = `[${vars.projectName}] Defect ${humanize(vars.toStatus)}: ${vars.defectTitle}`;
    return {
      subject,
      ...layout({
        title: 'Defect status changed',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `${vars.changedByName} moved the defect "${vars.defectTitle}" from ${humanize(vars.fromStatus)} to ${humanize(vars.toStatus)} in ${vars.organizationName} / ${vars.projectName}.`,
        ],
        action: { label: 'Open defect', url: vars.defectUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_run_failed: (vars) => {
    const failed = vars.failedCases === 1 ? '1 failed case' : `${vars.failedCases} failed cases`;
    const subject = `[${vars.projectName}] Test run "${vars.runName}" completed with ${failed}`;
    const blocked = vars.blockedCases === 0 ? '' : `, ${vars.blockedCases} blocked`;
    return {
      subject,
      ...layout({
        title: 'Test run completed with failures',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `${vars.completedByName} completed the test run "${vars.runName}" in ${vars.organizationName} / ${vars.projectName}: ${vars.failedCases} of ${vars.totalCases} cases failed${blocked}.`,
        ],
        action: { label: 'Open test run', url: vars.runUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_case_review_requested: (vars) => {
    const subject = `[${vars.projectName}] Review requested: ${vars.caseTitle} (version ${vars.version})`;
    return {
      subject,
      ...layout({
        title: 'Test case review requested',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `${vars.actorName} asked you to review version ${vars.version} of the test case "${vars.caseTitle}" in ${vars.organizationName} / ${vars.projectName}.`,
          ...(vars.comment === '' ? [] : [`Note: ${vars.comment}`]),
        ],
        action: { label: 'Open test case', url: vars.caseUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_case_review_changes_requested: (vars) => {
    const subject = `[${vars.projectName}] Changes requested: ${vars.caseTitle} (version ${vars.version})`;
    return {
      subject,
      ...layout({
        title: 'Changes requested on a test case',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `${vars.actorName} requested changes on version ${vars.version} of the test case "${vars.caseTitle}" in ${vars.organizationName} / ${vars.projectName}.`,
          ...(vars.comment === '' ? [] : [`Comment: ${vars.comment}`]),
        ],
        action: { label: 'Open test case', url: vars.caseUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_case_review_approved: (vars) => {
    const subject = `[${vars.projectName}] Approved: ${vars.caseTitle} (version ${vars.version})`;
    return {
      subject,
      ...layout({
        title: 'Test case approved',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `Version ${vars.version} of the test case "${vars.caseTitle}" in ${vars.organizationName} / ${vars.projectName} is approved; ${vars.actorName} gave the closing approval.`,
        ],
        action: { label: 'Open test case', url: vars.caseUrl },
        footer: NO_REPLY,
      }),
    };
  },

  coverage_gap_critical_opened: (vars) => {
    const subject = `[${vars.projectName}] Critical coverage gap: ${vars.entityLabel}`;
    return {
      subject,
      ...layout({
        title: 'Critical coverage gap',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `${GAP_OCCURRENCE[vars.occurrence] ?? GAP_OCCURRENCE['opened']} in ${vars.organizationName} / ${vars.projectName} on ${formatDate(vars.detectedAt)}.`,
          `${vars.entityLabel}: ${humanize(vars.gapType)}. ${vars.reason}`,
        ],
        action: { label: 'Review coverage gaps', url: vars.gapsUrl },
        footer: NO_REPLY,
      }),
    };
  },

  coverage_gap_acceptance_expiring: (vars) => {
    const subject = `[${vars.projectName}] Gap acceptance expires ${formatDate(vars.expiresAt)}: ${vars.entityLabel}`;
    return {
      subject,
      ...layout({
        title: 'Coverage gap acceptance expiring',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `The acceptance of the coverage gap "${humanize(vars.gapType)}" on ${vars.entityLabel} in ${vars.organizationName} / ${vars.projectName}, accepted by ${vars.acceptedByName}, expires on ${formatDate(vars.expiresAt)}.`,
          'After that the gap counts as open again. Fix it, or review and renew the acceptance.',
        ],
        action: { label: 'Review the acceptance', url: vars.gapsUrl },
        footer: NO_REPLY,
      }),
    };
  },

  release_readiness_degraded: (vars) => {
    const subject = `[${vars.projectName}] Release ${vars.releaseName} readiness: ${decisionLabel(vars.fromDecision)} → ${decisionLabel(vars.toDecision)}`;
    return {
      subject,
      ...layout({
        title: 'Release readiness degraded',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          `The readiness decision of the release ${vars.releaseName} in ${vars.organizationName} / ${vars.projectName} went from ${decisionLabel(vars.fromDecision)} to ${decisionLabel(vars.toDecision)} on ${formatDate(vars.capturedAt)}.`,
          ...(vars.findings === '' ? [] : [`Main findings: ${vars.findings}`]),
        ],
        action: { label: 'Open release readiness', url: vars.releaseUrl },
        footer: NO_REPLY,
      }),
    };
  },

  test_case_review_stale: (vars) => {
    const days = vars.daysOpen === 1 ? '1 day' : `${vars.daysOpen} days`;
    const subject = `[${vars.projectName}] Review open for ${days}: ${vars.caseTitle} (version ${vars.version})`;
    return {
      subject,
      ...layout({
        title: 'Test case review is overdue',
        greeting: `Hello ${vars.recipientName},`,
        paragraphs: [
          vars.role === 'submitter'
            ? `The review you requested for version ${vars.version} of "${vars.caseTitle}" in ${vars.organizationName} / ${vars.projectName} has been open for ${days}.`
            : `You were asked to review version ${vars.version} of "${vars.caseTitle}" in ${vars.organizationName} / ${vars.projectName}; the review has been open for ${days} and still waits for your decision.`,
        ],
        action: { label: 'Open the review', url: vars.caseUrl },
        footer: NO_REPLY,
      }),
    };
  },
};

export function renderEmail<T extends NotificationType>(
  type: T,
  vars: EmailTemplateVars[T],
): RenderedEmail {
  return emailTemplates[type](vars);
}
