import { Injectable } from '@nestjs/common';
import { AuditAction, Project, ProjectStatus } from '@prisma/client';
import {
  CreateProjectInput,
  ListProjectsQuery,
  PROJECT_PLANNED_DATES_ORDER_MESSAGE,
  Paginated,
  PlannedBudgetView,
  ProjectCreatorView,
  ProjectView,
  UpdateProjectInput,
  currencyMinorUnits,
} from '@qa-flow-hub/shared';
import {
  ConflictError,
  DuplicateResourceError,
  NotFoundError,
  ValidationError,
} from '../../errors';
import { OrganizationMembersRepository } from '../organizations/organization-members.repository';
import { UsageLimitsService } from '../billing/usage-limits.service';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from './project-access.service';
import { TenantContextService } from '../../database/tenant-context.service';
import { ProjectWithCreator, ProjectsRepository } from './projects.repository';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly limits: UsageLimitsService,
    private readonly tenant: TenantContextService,
    private readonly members: OrganizationMembersRepository,
  ) {}

  /**
   * Note what is absent from every method here: `organizationId`. The
   * repository takes it from the request context, so this service cannot scope
   * a query to the wrong tenant even by mistake — there is no argument to get
   * wrong.
   */
  async create(input: CreateProjectInput): Promise<ProjectView> {
    if ((await this.projects.findByKey(input.key)) !== null) {
      // Checked here for a readable error; the database also has a unique
      // index on (organizationId, key), which is what actually guarantees it
      // under concurrency.
      throw new DuplicateResourceError('project', 'key');
    }

    const project = await this.limits.guard('projects', 1, (tx) =>
      this.projects.create(
        {
          name: input.name,
          key: input.key,
          createdById: this.tenant.userId ?? null,
          ...(input.description === undefined ? {} : { description: input.description }),
        },
        tx,
      ),
    );

    await this.audit.record({
      action: AuditAction.create,
      entityType: 'Project',
      entityId: project.id,
      summary: `Created the project ${project.key} — ${project.name}`,
      changes: { name: project.name, key: project.key },
    });

    return toProjectView(project);
  }

  /**
   * Only the projects the caller may see: the filter is part of the query, so
   * `meta.total`, search and pagination all count visible projects alone.
   */
  async list(query: ListProjectsQuery): Promise<Paginated<ProjectView>> {
    const visible = await this.access.visibleProjectIds();
    const page = await this.projects.list(query, {
      ...(visible === null ? {} : { ids: visible }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.search === undefined ? {} : { search: query.search }),
      ...(query.createdById === undefined ? {} : { createdById: query.createdById }),
      ...(query.createdFrom === undefined ? {} : { createdFrom: new Date(query.createdFrom) }),
      ...(query.createdTo === undefined ? {} : { createdTo: new Date(query.createdTo) }),
    });
    return { data: page.data.map((project) => toProjectView(project)), meta: page.meta };
  }

  /** Who created the projects the caller can see, for the list filter. */
  async creators(): Promise<ProjectCreatorView[]> {
    const visible = await this.access.visibleProjectIds();
    return this.projects.creators(visible ?? undefined);
  }

  async get(id: string): Promise<ProjectView> {
    const project = await this.require(id);
    return toProjectView(project, await this.budgetVisible(project.id));
  }

  /**
   * The planned budget is money, so it is shown only to who can manage the
   * project; everyone else gets `plannedBudgetAvailable: false`, never a 0.
   */
  private budgetVisible(projectId: string): Promise<boolean> {
    return this.access.hasPermission(projectId, 'project.manage');
  }

  async update(id: string, input: UpdateProjectInput): Promise<ProjectView> {
    const existing = await this.require(id);

    // An archived project is read-only. Without this, "archived" would be a
    // label rather than a state, and a closed release could still be edited.
    if (existing.status === ProjectStatus.archived) {
      throw new ConflictError('Restore the project before editing it');
    }

    // Only a change is checked: a lead who has since lost access must not
    // block editing the other fields.
    if (input.leadId !== undefined && input.leadId !== null && input.leadId !== existing.leadId) {
      await this.assertLead(id, input.leadId);
    }

    // The body may carry one date only; the order is checked against the
    // stored other one, as the schema can only see what was sent.
    const plannedStartDate =
      input.plannedStartDate === undefined
        ? isoDay(existing.plannedStartDate)
        : input.plannedStartDate;
    const plannedDeliveryDate =
      input.plannedDeliveryDate === undefined
        ? isoDay(existing.plannedDeliveryDate)
        : input.plannedDeliveryDate;
    if (
      plannedStartDate !== null &&
      plannedDeliveryDate !== null &&
      plannedStartDate > plannedDeliveryDate
    ) {
      throw new ValidationError(PROJECT_PLANNED_DATES_ORDER_MESSAGE, [
        { path: 'plannedDeliveryDate', message: PROJECT_PLANNED_DATES_ORDER_MESSAGE },
      ]);
    }

    const updated = await this.projects.update(id, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.leadId === undefined ? {} : { leadId: input.leadId }),
      ...(input.plannedStartDate === undefined
        ? {}
        : { plannedStartDate: toDate(input.plannedStartDate) }),
      ...(input.plannedDeliveryDate === undefined
        ? {}
        : { plannedDeliveryDate: toDate(input.plannedDeliveryDate) }),
      // The amount goes to Postgres as the validated string: NUMERIC, no float.
      ...(input.plannedBudget === undefined
        ? {}
        : {
            plannedBudgetAmount: input.plannedBudget?.amount ?? null,
            plannedBudgetCurrency: input.plannedBudget?.currency ?? null,
          }),
    });
    if (updated === null) {
      throw new NotFoundError('Project');
    }

    await this.audit.record({
      action: AuditAction.update,
      entityType: 'Project',
      entityId: id,
      summary: `Updated the project ${updated.key}`,
      changes: { ...input },
    });

    return toProjectView(updated, await this.budgetVisible(id));
  }

  /**
   * Archiving, not deleting. A project holds the test history somebody will be
   * asked about in an audit two years from now; the honest operation is "stop
   * using this", not "destroy it".
   */
  async archive(id: string): Promise<ProjectView> {
    const project = await this.require(id);
    if (project.status === ProjectStatus.archived) {
      throw new ConflictError('The project is already archived');
    }

    const updated = await this.projects.update(id, {
      status: ProjectStatus.archived,
      archivedAt: new Date(),
    });
    if (updated === null) {
      throw new NotFoundError('Project');
    }

    await this.audit.record({
      action: AuditAction.archive,
      entityType: 'Project',
      entityId: id,
      summary: `Archived the project ${project.key}`,
    });

    return toProjectView(updated);
  }

  async restore(id: string): Promise<ProjectView> {
    const project = await this.require(id);
    if (project.status !== ProjectStatus.archived) {
      throw new ConflictError('The project is not archived');
    }

    const updated = await this.projects.update(id, {
      status: ProjectStatus.active,
      archivedAt: null,
    });
    if (updated === null) {
      throw new NotFoundError('Project');
    }

    await this.audit.record({
      action: AuditAction.restore,
      entityType: 'Project',
      entityId: id,
      summary: `Restored the project ${project.key}`,
    });

    return toProjectView(updated);
  }

  /**
   * The same rule as assigning work: an active member of this organization who
   * can already see the project. Nothing is granted here.
   */
  private async assertLead(projectId: string, leadId: string): Promise<void> {
    const membership = await this.members.findActiveMembership(
      leadId,
      this.tenant.requireOrganizationId(),
    );
    if (membership === null) {
      throw new ValidationError('The lead is not a member of this organization', [
        { path: 'leadId', message: 'The lead is not a member of this organization' },
      ]);
    }
    if (!(await this.access.memberSees(projectId, leadId, membership.role))) {
      throw new ValidationError('The lead has no access to this project', [
        { path: 'leadId', message: 'The lead has no access to this project' },
      ]);
    }
  }

  private async require(id: string): Promise<ProjectWithCreator> {
    const project = await this.projects.findByIdWithCreator(id);
    if (project === null) {
      // The repository already filtered by organization, so another tenant's
      // project reaches this line as a plain 404. Not found and not yours are
      // the same answer on purpose.
      throw new NotFoundError('Project');
    }

    // The project is only known now, which is why this is not in a guard: the
    // route's roles are re-checked against the role this project grants.
    await this.access.assertRouteAccess(project.id);
    return project;
  }
}

function toDate(value: string | null): Date | null {
  return value === null ? null : new Date(`${value}T00:00:00Z`);
}

function isoDay(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

function toPerson(person: ProjectCreatorView | null | undefined): ProjectCreatorView | null {
  return person === undefined || person === null
    ? null
    : { id: person.id, fullName: person.fullName };
}

function toBudget(project: Project): PlannedBudgetView | null {
  const { plannedBudgetAmount: amount, plannedBudgetCurrency: currency } = project;
  if (amount === null || currency === null) return null;
  // Decimal.toFixed, not Number: the stored value is printed, never rounded
  // through a float. Validation keeps its decimals within the currency's.
  return { amount: amount.toFixed(currencyMinorUnits(currency)), currency };
}

export function toProjectView(
  project: Project & {
    createdBy?: ProjectCreatorView | null;
    lead?: ProjectCreatorView | null;
  },
  budgetVisible = false,
): ProjectView {
  return {
    plannedBudgetAvailable: budgetVisible,
    plannedBudget: budgetVisible ? toBudget(project) : null,
    createdBy: toPerson(project.createdBy),
    lead: toPerson(project.lead),
    plannedStartDate: isoDay(project.plannedStartDate),
    plannedDeliveryDate: isoDay(project.plannedDeliveryDate),
    id: project.id,
    name: project.name,
    key: project.key,
    description: project.description,
    status: project.status,
    archivedAt: project.archivedAt?.toISOString() ?? null,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}
