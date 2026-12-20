import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service';
import type { TenantContextService } from '../../database/tenant-context.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import type { ProjectionMeta, ProjectionsRepository } from './projections.repository';
import { ProjectionsService } from './projections.service';

const NOW = new Date('2027-06-20T12:00:00.000Z');

function setup(
  enabled: boolean,
  stored: (ProjectionMeta & { payload?: unknown }) | null = null,
  cacheBytes = 1_000_000,
) {
  const repository = {
    find: vi.fn().mockResolvedValue(stored),
    payload: vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          stored === null
            ? null
            : { version: stored.version, json: JSON.stringify(stored.payload ?? null) },
        ),
      ),
    touch: vi.fn().mockResolvedValue(undefined),
    snapshot: vi.fn().mockResolvedValue({ snapshot: '10:12:', takenAt: NOW }),
    store: vi.fn().mockResolvedValue(true),
    recordError: vi.fn().mockResolvedValue(undefined),
    prune: vi.fn().mockResolvedValue(2),
    claimDue: vi.fn().mockResolvedValue([]),
  };
  const config = {
    projections: { enabled, workerIntervalMs: 1_000, freshnessMs: 3_600_000, batch: 3, cacheBytes },
  } as unknown as AppConfigService;
  const runForOrganization = vi.fn((_organizationId: string, work: () => unknown) => work());
  const tenant = {
    runForOrganization,
    get: () => ({ organizationId: 'o1' }),
  } as unknown as TenantContextService;
  const service = new ProjectionsService(
    repository as unknown as ProjectionsRepository,
    config,
    tenant,
    {} as ProjectAccessService,
  );
  const builder = vi.fn().mockResolvedValue({ value: { at: NOW, n: 1 }, validUntil: null });
  service.register('flaky', builder);
  return { service, repository, builder, runForOrganization };
}

describe('ProjectionsService.read', () => {
  it('computes live and stores nothing when disabled', async () => {
    const { service, repository, builder } = setup(false);
    const read = await service.read('p1', 'flaky', 'project', NOW);
    expect(read).toMatchObject({ source: 'live', value: { at: NOW, n: 1 } });
    expect(builder).toHaveBeenCalledWith('p1', 'project', NOW);
    expect(repository.find).not.toHaveBeenCalled();
    expect(repository.store).not.toHaveBeenCalled();
  });

  it('serves a servable projection without computing', async () => {
    const stored = {
      payload: { n: 2 },
      computedAt: new Date(NOW.getTime() - 60_000),
      validUntil: null,
      readAt: NOW,
      clean: true,
      version: '1|10:12:',
    };
    const { service, builder, repository } = setup(true, stored);
    const read = await service.read('p1', 'flaky', 'project', NOW);
    expect(read).toEqual({
      value: { n: 2 },
      computedAt: stored.computedAt,
      validUntil: null,
      source: 'projection',
    });
    expect(builder).not.toHaveBeenCalled();
    expect(repository.touch).not.toHaveBeenCalled();
  });

  it('parses a version once and serves it frozen from the cache (S8-F6)', async () => {
    const stored = {
      payload: { rows: [{ n: 1 }] },
      computedAt: new Date(NOW.getTime() - 60_000),
      validUntil: null,
      readAt: NOW,
      clean: true,
      version: '1|10:12:',
    };
    const { service, repository } = setup(true, stored);
    const first = await service.read<{ rows: Array<{ n: number }> }>('p1', 'flaky', 'project', NOW);
    const second = await service.read<{ rows: Array<{ n: number }> }>(
      'p1',
      'flaky',
      'project',
      NOW,
    );
    expect(second.value).toBe(first.value);
    expect(repository.find).toHaveBeenCalledTimes(2);
    expect(repository.payload).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(first.value.rows[0])).toBe(true);
    expect(service.cacheStats()).toMatchObject({ entries: 1, hits: 1, misses: 1 });

    repository.find.mockResolvedValueOnce({ ...stored, version: '2|11:13:' });
    repository.payload.mockResolvedValueOnce({ version: '2|11:13:', json: '{"rows":[]}' });
    const third = await service.read('p1', 'flaky', 'project', NOW);
    expect(third.value).toEqual({ rows: [] });
    expect(repository.payload).toHaveBeenCalledTimes(2);
  });

  it('re-reads the payload on every request when the cache is disabled', async () => {
    const stored = {
      payload: { n: 3 },
      computedAt: new Date(NOW.getTime() - 60_000),
      validUntil: null,
      readAt: NOW,
      clean: true,
      version: '1|10:12:',
    };
    const { service, repository } = setup(true, stored, 0);
    await service.read('p1', 'flaky', 'project', NOW);
    await service.read('p1', 'flaky', 'project', NOW);
    expect(repository.payload).toHaveBeenCalledTimes(2);
    expect(service.cacheStats().entries).toBe(0);
  });

  it('recomputes a dirty projection and stores it with the snapshot taken first', async () => {
    const stored = {
      payload: {},
      computedAt: NOW,
      validUntil: null,
      readAt: NOW,
      clean: false,
      version: '1|10:12:',
    };
    const { service, builder, repository } = setup(true, stored);
    const read = await service.read('p1', 'flaky', 'project', NOW);
    expect(read).toMatchObject({ source: 'live', value: { at: NOW.toISOString(), n: 1 } });
    expect(repository.snapshot.mock.invocationCallOrder[0]).toBeLessThan(
      builder.mock.invocationCallOrder[0] as number,
    );
    expect(repository.store).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', kind: 'flaky', snapshot: '10:12:' }),
    );
  });

  it('falls back to the live result when the projection tables fail', async () => {
    const { service, repository } = setup(true);
    repository.find.mockRejectedValueOnce(new Error('relation missing'));
    repository.store.mockRejectedValueOnce(new Error('relation missing'));
    await expect(service.read('p1', 'flaky', 'project', NOW)).resolves.toMatchObject({
      source: 'live',
    });
  });
});

describe('ProjectionsService.drain', () => {
  it('refreshes each claimed row inside its organization and counts failures', async () => {
    const { service, repository, builder, runForOrganization } = setup(true);
    repository.claimDue.mockResolvedValueOnce([
      { organizationId: 'o1', projectId: 'p1', kind: 'flaky', scopeKey: 'source=all' },
      { organizationId: 'o2', projectId: 'p2', kind: 'flaky', scopeKey: 'source=all' },
    ]);
    builder.mockResolvedValueOnce({ value: 1, validUntil: null });
    builder.mockRejectedValueOnce(new Error('boom'));
    await expect(service.drain()).resolves.toEqual({
      pruned: 2,
      claimed: 2,
      refreshed: 1,
      failed: 1,
    });
    expect(repository.claimDue).toHaveBeenCalledWith(3, 120, 3_600, 604_800);
    expect(runForOrganization).toHaveBeenCalledWith('o1', expect.any(Function));
    expect(runForOrganization).toHaveBeenCalledWith('o2', expect.any(Function));
    expect(repository.recordError).toHaveBeenCalledWith('p2', 'flaky', 'source=all', 'boom');
  });
});
