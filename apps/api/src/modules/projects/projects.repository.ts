import { Injectable } from '@nestjs/common';
import { Prisma, Project, ProjectStatus } from '@prisma/client';
import { Paginated, PaginationQuery, buildPaginationMeta } from '@qa-flow-hub/shared';
import { PrismaService, PrismaTransaction } from '../../database/prisma.service';
import { TenantAwareRepository } from '../../database/tenant-aware.repository';
import { TenantContextService } from '../../database/tenant-context.service';

const person = { select: { id: true, fullName: true } } as const;

const withCreator = {
  createdBy: person,
  lead: person,
} satisfies Prisma.ProjectInclude;

export type ProjectWithCreator = Prisma.ProjectGetPayload<{ include: typeof withCreator }>;

export interface ProjectFilters {
  status?: ProjectStatus;
  search?: string;
  createdById?: string;
  /** Inclusive bounds on `createdAt`. */
  createdFrom?: Date;
  createdTo?: Date;
  /** Restricts the list to these projects; absent means every project of the organization. */
  ids?: readonly string[];
}

/**
 * The first tenant-scoped repository, and the template for the rest.
 *
 * Note what is *not* here: no method accepts an `organizationId` argument. The
 * organization comes from the request context through `scope()`/`active()`, so
 * a caller cannot pass the wrong one, and a caller cannot forget to pass it.
 */
@Injectable()
export class ProjectsRepository extends TenantAwareRepository {
  constructor(prisma: PrismaService, tenant: TenantContextService) {
    super(prisma, tenant);
  }

  async findById(id: string): Promise<Project | null> {
    return this.prisma.project.findFirst({ where: this.active({ id }) });
  }

  async findByIdWithCreator(id: string): Promise<ProjectWithCreator | null> {
    return this.prisma.project.findFirst({ where: this.active({ id }), include: withCreator });
  }

  async findByKey(key: string): Promise<Project | null> {
    return this.prisma.project.findFirst({ where: this.active({ key }) });
  }

  async list(
    query: PaginationQuery,
    filters: ProjectFilters = {},
  ): Promise<Paginated<ProjectWithCreator>> {
    const createdAt: Prisma.DateTimeFilter = {
      ...(filters.createdFrom === undefined ? {} : { gte: filters.createdFrom }),
      ...(filters.createdTo === undefined ? {} : { lte: filters.createdTo }),
    };
    const where: Prisma.ProjectWhereInput = this.active({
      ...(filters.ids === undefined ? {} : { id: { in: [...filters.ids] } }),
      ...(filters.status === undefined ? {} : { status: filters.status }),
      ...(filters.createdById === undefined ? {} : { createdById: filters.createdById }),
      ...(Object.keys(createdAt).length === 0 ? {} : { createdAt }),
      ...(filters.search === undefined
        ? {}
        : {
            OR: [
              { name: { contains: filters.search, mode: Prisma.QueryMode.insensitive } },
              { key: { contains: filters.search.toUpperCase() } },
            ],
          }),
    });

    const [data, total] = await Promise.all([
      this.prisma.project.findMany({
        where,
        include: withCreator,
        orderBy: { createdAt: 'desc' },
        ...this.page(query),
      }),
      this.prisma.project.count({ where }),
    ]);

    return { data, meta: buildPaginationMeta(query, total) };
  }

  async create(
    data: Omit<Prisma.ProjectUncheckedCreateInput, 'organizationId'>,
    tx?: PrismaTransaction,
  ): Promise<ProjectWithCreator> {
    const client = tx ?? this.prisma;
    return client.project.create({
      data: { ...data, organizationId: this.organizationId },
      include: withCreator,
    });
  }

  /** Distinct recorded creators of the given projects (every project when absent), by name. */
  async creators(ids?: readonly string[]): Promise<Array<{ id: string; fullName: string }>> {
    const rows = await this.prisma.project.findMany({
      where: this.active({
        createdById: { not: null },
        ...(ids === undefined ? {} : { id: { in: [...ids] } }),
      }),
      distinct: ['createdById'],
      select: { createdBy: person },
    });
    return rows
      .flatMap((row) => (row.createdBy === null ? [] : [row.createdBy]))
      .sort((a, b) => a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id));
  }

  /**
   * Updates are expressed as `updateMany` with the tenant filter rather than
   * `update({ where: { id } })`. `update` by primary key would happily modify
   * another organization's row; `updateMany` cannot, because the filter is part
   * of the statement. The count tells the service whether the row existed
   * *within this organization*.
   */
  async update(
    id: string,
    data: Prisma.ProjectUncheckedUpdateManyInput,
  ): Promise<ProjectWithCreator | null> {
    const { count } = await this.prisma.project.updateMany({ where: this.active({ id }), data });
    return count === 0 ? null : this.findByIdWithCreator(id);
  }

  /** Soft delete: history and audit entries keep pointing at a real row. */
  async softDelete(id: string): Promise<boolean> {
    const { count } = await this.prisma.project.updateMany({
      where: this.active({ id }),
      data: { deletedAt: new Date() },
    });
    return count > 0;
  }

  /**
   * Reserves the next value of a per-project counter and returns the
   * human-readable key (WEB-R-14).
   *
   * The increment and the read happen in one statement, so two concurrent
   * requests cannot be handed the same number. Callers pass their transaction
   * so the reservation rolls back with the entity it was for.
   */
  async nextKey(
    projectId: string,
    counter: 'requirementCounter' | 'testCaseCounter' | 'defectCounter' | 'workItemCounter',
    infix: 'R' | 'C' | 'D' | 'W',
    tx: PrismaTransaction,
  ): Promise<string> {
    const project = await tx.project.update({
      where: { id: projectId, organizationId: this.organizationId },
      data: { [counter]: { increment: 1 } },
      select: {
        key: true,
        requirementCounter: true,
        testCaseCounter: true,
        defectCounter: true,
        workItemCounter: true,
      },
    });

    return `${project.key}-${infix}-${project[counter]}`;
  }
}
