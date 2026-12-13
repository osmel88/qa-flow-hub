import { Injectable } from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import {
  DEFAULT_PROJECT_QUALITY_CONFIG,
  ProjectQualityConfig,
  ProjectQualitySettingsView,
  QualityConfigInForce,
  UpdateProjectQualitySettingsInput,
  readQualityConfig,
} from '@qa-flow-hub/shared';
import { PrismaService } from '../../database/prisma.service';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { QualitySettingsRepository } from './quality-settings.repository';

/** Dotted paths whose value differs, for the audit entry (`flaky.window`, …). */
export function changedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (
    typeof before === 'object' &&
    before !== null &&
    typeof after === 'object' &&
    after !== null
  ) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys]
      .sort()
      .flatMap((key) =>
        changedPaths(
          (before as Record<string, unknown>)[key],
          (after as Record<string, unknown>)[key],
          prefix === '' ? key : `${prefix}.${key}`,
        ),
      );
  }
  return before === after ? [] : [prefix];
}

/**
 * Project quality configuration (S8-F3, ADR 0028): one versioned row per
 * project, read by readiness, flaky detection, QA metrics and history. A
 * project without a row uses the defaults (the former constants), version 0.
 */
@Injectable()
export class QualitySettingsService {
  constructor(
    private readonly settingsRows: QualitySettingsRepository,
    private readonly access: ProjectAccessService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The configuration in force. No access check: callers already checked the project. */
  async inForce(projectId: string): Promise<QualityConfigInForce> {
    const row = await this.settingsRows.find(projectId);
    return row === null
      ? { version: 0, config: defaults() }
      : { version: row.version, config: readQualityConfig(row.config) };
  }

  /** The configured gate environment if still live; `unavailable` when it was archived or deleted. */
  async gateEnvironment(
    projectId: string,
    config: ProjectQualityConfig,
  ): Promise<{ environment: { id: string; name: string } | null; unavailable: boolean }> {
    const id = config.readiness.gateEnvironmentId;
    if (id === null) return { environment: null, unavailable: false };
    const environment = await this.settingsRows.environment(projectId, id);
    return { environment, unavailable: environment === null };
  }

  async settings(projectIdInput: string): Promise<ProjectQualitySettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const row = await this.settingsRows.find(projectId);
    const config = row === null ? defaults() : readQualityConfig(row.config);
    const gate = await this.gateEnvironment(projectId, config);
    return {
      projectId,
      version: row?.version ?? 0,
      config,
      customized: row !== null,
      defaults: defaults(),
      gateEnvironment: gate.environment,
      gateEnvironmentUnavailable: gate.unavailable,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async update(
    projectIdInput: string,
    input: UpdateProjectQualitySettingsInput,
    userId: string,
  ): Promise<ProjectQualitySettingsView> {
    const projectId = await this.requireProject(projectIdInput);
    const config = input.config;
    const environmentId = config.readiness.gateEnvironmentId;
    if (
      environmentId !== null &&
      (await this.settingsRows.environment(projectId, environmentId)) === null
    ) {
      throw new ValidationError('The gate environment must be a live environment of the project', [
        { path: 'config.readiness.gateEnvironmentId', message: 'Unknown or archived environment' },
      ]);
    }
    const conflict = (current: number) =>
      new ConflictError(
        'The quality configuration was changed by someone else; reload and try again',
        { version: current },
      );
    await this.prisma.runInTransaction(async (tx) => {
      const row = await this.settingsRows.find(projectId, tx);
      const current = row?.version ?? 0;
      if (current !== input.version) throw conflict(current);
      const before = row === null ? defaults() : readQualityConfig(row.config);
      const json = config as unknown as Prisma.InputJsonValue;
      if (row === null) {
        try {
          await this.settingsRows.create(projectId, json, userId, tx);
        } catch (error: unknown) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw conflict(1);
          }
          throw error;
        }
      } else if (!(await this.settingsRows.update(projectId, current, json, userId, tx))) {
        throw conflict(current + 1);
      }
      const changed = changedPaths(before, config);
      await this.audit.record(
        {
          action: AuditAction.update,
          entityType: 'ProjectQualitySetting',
          entityId: projectId,
          summary: `Quality configuration v${current + 1}: ${changed.length === 0 ? 'no change' : changed.join(', ')}`,
          changes: {
            version: { before: current, after: current + 1 },
            changed,
            before,
            after: config,
          } as unknown as Prisma.InputJsonValue,
        },
        tx,
      );
    });
    return this.settings(projectId);
  }

  private async requireProject(projectIdInput: string): Promise<string> {
    const projectId = await this.access.authorizeProjectScope(projectIdInput);
    if (projectId === null) throw new NotFoundError('Project');
    return projectId;
  }
}

function defaults(): ProjectQualityConfig {
  return structuredClone(DEFAULT_PROJECT_QUALITY_CONFIG);
}
