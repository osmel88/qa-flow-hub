import { z } from 'zod';
import { ORGANIZATION_ROLES, OrganizationRoleName } from '../auth/auth.contracts.js';
import { paginationQuerySchema } from '../common/pagination.js';

export const PROJECT_STATUSES = ['active', 'archived'] as const;

/**
 * The project key is the prefix of every human-readable identifier in the
 * project (`WEB-C-102`), so it is short, uppercase and immutable after
 * creation: changing it would orphan every key anybody has ever written in a
 * ticket, a chat message or a release note.
 */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]*$/;
export const PROJECT_KEY_MIN_LENGTH = 2;
export const PROJECT_KEY_MAX_LENGTH = 8;
/** The single wording of the rule: the API error and the UI hint both use it. */
export const PROJECT_KEY_RULE = '2 to 8 uppercase letters or digits, starting with a letter.';

export const projectKeySchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(PROJECT_KEY_MIN_LENGTH, PROJECT_KEY_RULE)
  .max(PROJECT_KEY_MAX_LENGTH, PROJECT_KEY_RULE)
  .regex(PROJECT_KEY_PATTERN, PROJECT_KEY_RULE);

export const createProjectSchema = z.object({
  name: z.string().trim().min(2).max(120),
  key: projectKeySchema,
  description: z.string().trim().max(2000).optional(),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

/**
 * `status` is absent on purpose: archiving is a transition with rules (it sets
 * `archivedAt`, and an archived project rejects writes), not a field somebody
 * types. It has its own endpoints, `POST /projects/:id/archive` and
 * `/restore`, so the audit trail records the intent rather than a diff.
 */
/** A calendar day, `YYYY-MM-DD`: no time and no time zone, so it never shifts. */
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Not a valid date');

export const PROJECT_PLANNED_DATES_ORDER_MESSAGE =
  'The planned delivery date cannot be before the planned start date';

/**
 * Whether the planned dates are in order; a missing date never conflicts. The
 * API checks the stored value too when only one of them is sent.
 */
export function plannedDatesInOrder(value: {
  plannedStartDate?: string | null | undefined;
  plannedDeliveryDate?: string | null | undefined;
}): boolean {
  return (
    value.plannedStartDate === undefined ||
    value.plannedStartDate === null ||
    value.plannedDeliveryDate === undefined ||
    value.plannedDeliveryDate === null ||
    value.plannedStartDate <= value.plannedDeliveryDate
  );
}

/**
 * Whether an active project's planned delivery day is already past. Both are
 * calendar days (`YYYY-MM-DD`, compared as text): `today` is the viewer's own
 * day, so no time zone moves either. Delivery today is not overdue yet, and an
 * archived project or one without a delivery day never is.
 */
export function projectDeliveryOverdue(
  project: { status: (typeof PROJECT_STATUSES)[number]; plannedDeliveryDate: string | null },
  today: string,
): boolean {
  return (
    project.status === 'active' &&
    project.plannedDeliveryDate !== null &&
    project.plannedDeliveryDate < today
  );
}

/** Whole digits a planned budget may have: up to 999,999,999,999 in any currency. */
export const PLANNED_BUDGET_MAX_INTEGER_DIGITS = 12;
export const PLANNED_BUDGET_AMOUNT_RULE =
  'Use a plain amount of 0 or more, such as 1500.50: up to 12 whole digits, a dot for decimals';
export const PLANNED_BUDGET_CURRENCY_RULE = 'Use an ISO 4217 currency code, such as EUR';

const PLANNED_BUDGET_AMOUNT_PATTERN = new RegExp(
  `^\\d{1,${PLANNED_BUDGET_MAX_INTEGER_DIGITS}}(\\.\\d+)?$`,
);

/** Whether `code` is a current ISO 4217 currency code, in upper case. */
export function isIsoCurrency(code: string): boolean {
  return /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf('currency').includes(code);
}

/** The decimals an ISO 4217 currency has (from Intl): EUR 2, JPY 0, BHD 3. */
export function currencyMinorUnits(currency: string): number {
  return (
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/**
 * A planned budget: a planning figure, not spending, billing or a charge. The
 * amount travels as a decimal string so no floating point ever touches it;
 * zero is a budget, unlike `null`. Amount and currency come together or not at
 * all, and the amount may not carry more decimals than its currency has.
 */
export const plannedBudgetSchema = z
  .object({
    amount: z.string().trim().regex(PLANNED_BUDGET_AMOUNT_PATTERN, PLANNED_BUDGET_AMOUNT_RULE),
    currency: z.string().trim().toUpperCase().refine(isIsoCurrency, PLANNED_BUDGET_CURRENCY_RULE),
  })
  .strict()
  .superRefine((budget, ctx) => {
    if (!isIsoCurrency(budget.currency)) return;
    const decimals = budget.amount.split('.')[1]?.length ?? 0;
    const allowed = currencyMinorUnits(budget.currency);
    if (decimals > allowed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount'],
        message: `${budget.currency} allows at most ${allowed} decimals`,
      });
    }
  });
export type PlannedBudgetInput = z.infer<typeof plannedBudgetSchema>;

/** The stored amount with its currency's decimals, e.g. `1500.50` EUR, `1500` JPY. */
export interface PlannedBudgetView {
  amount: string;
  currency: string;
}

/**
 * The planning fields are optional and `null` clears them. `leadId` must be a
 * member who can already see the project: naming a lead never grants access.
 */
export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).nullish(),
    leadId: z.string().trim().min(1).max(64).nullish(),
    plannedStartDate: calendarDate.nullish(),
    plannedDeliveryDate: calendarDate.nullish(),
    /** Both parts or `null` to clear; read and written with `project.manage` only. */
    plannedBudget: plannedBudgetSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  })
  .refine(plannedDatesInOrder, {
    message: PROJECT_PLANNED_DATES_ORDER_MESSAGE,
    path: ['plannedDeliveryDate'],
  });
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

/**
 * Filters combine with AND. `createdFrom` and `createdTo` are instants with an
 * offset and both bounds are inclusive; the web sends the start and the end of
 * the chosen local days. `createdById` matches the recorded creator only, so a
 * project whose creator is unknown never matches it.
 */
export const listProjectsQuerySchema = paginationQuerySchema
  .extend({
    status: z.enum(PROJECT_STATUSES).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    createdById: z.string().trim().min(1).max(64).optional(),
    createdFrom: z.string().datetime({ offset: true }).optional(),
    createdTo: z.string().datetime({ offset: true }).optional(),
  })
  .refine(
    (query) =>
      query.createdFrom === undefined ||
      query.createdTo === undefined ||
      Date.parse(query.createdFrom) <= Date.parse(query.createdTo),
    { message: 'createdFrom must not be after createdTo', path: ['createdTo'] },
  );
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

/**
 * A project grant *narrows or widens the organization role for one project*,
 * it does not create a second, parallel role system. Anything absent from
 * `project_members` falls back to the organization role, which is why the MVP
 * needs no migration to adopt this: a project with no grants behaves exactly as
 * it did before.
 */
/**
 * A grant is what makes a project visible to a member who is not an owner or
 * admin. `role: null` gives access with the member's organization role;
 * a role narrows or raises it inside this project.
 */
export const grantProjectRoleSchema = z.object({
  userId: z.string().trim().min(1).max(64),
  role: z.enum(ORGANIZATION_ROLES).nullable(),
});
export type GrantProjectRoleInput = z.infer<typeof grantProjectRoleSchema>;

export const updateProjectRoleSchema = z.object({
  role: z.enum(ORGANIZATION_ROLES),
});
export type UpdateProjectRoleInput = z.infer<typeof updateProjectRoleSchema>;

export interface ProjectMemberView {
  userId: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  organizationRole: OrganizationRoleName;
  /** `null` when there is no grant or the grant keeps the organization role. */
  projectRole: OrganizationRoleName | null;
  /**
   * Whether this person can see the project at all: owners and admins always,
   * everybody else only with a grant.
   */
  hasAccess: boolean;
  /** What the API will actually enforce inside this project; `null` without access. */
  effectiveRole: OrganizationRoleName | null;
  grantedAt: string | null;
}

/** The member who created a project, as shown in the project list. */
export interface ProjectCreatorView {
  id: string;
  fullName: string;
}

export interface ProjectView {
  id: string;
  name: string;
  key: string;
  description: string | null;
  status: (typeof PROJECT_STATUSES)[number];
  archivedAt: string | null;
  /**
   * Who created the project. `null` when it was never recorded: projects older
   * than the field whose creation is not in the audit trail stay unknown.
   */
  createdBy: ProjectCreatorView | null;
  /** The member responsible for the project, if one was named; not the creator. */
  lead: ProjectCreatorView | null;
  /** Planned calendar days, `YYYY-MM-DD`; `null` when not planned. */
  plannedStartDate: string | null;
  plannedDeliveryDate: string | null;
  /**
   * Whether the caller may see the planned budget: only with `project.manage`
   * in this project, and only where the project is read one at a time
   * (`GET /projects/:id` and the edit). When `false`, `plannedBudget` is
   * `null` and says nothing about whether a budget exists.
   */
  plannedBudgetAvailable: boolean;
  plannedBudget: PlannedBudgetView | null;
  createdAt: string;
  updatedAt: string;
}
