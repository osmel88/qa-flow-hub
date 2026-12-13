import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { ReleaseReadinessSnapshotsService } from './release-readiness-snapshots.service';
import { ReleaseReadinessService } from './release-readiness.service';

@ApiTags('releases')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('releases')
export class ReleaseReadinessController {
  constructor(
    private readonly readiness: ReleaseReadinessService,
    private readonly snapshots: ReleaseReadinessSnapshotsService,
  ) {}

  @RequirePermission('analytics.read')
  @Get(':id/readiness')
  @ApiOperation({
    summary: 'Release readiness report: GO / GO WITH RISKS / NO-GO / INSUFFICIENT DATA',
    description:
      'Derived on every read from quality gates, runs, plans, cycles, defects, coverage gaps, risk, flaky detection and exploratory sessions. Publication stores a snapshot (S8-F2).',
  })
  get(@Param('id') id: string) {
    return this.readiness.get(id);
  }

  @RequirePermission('analytics.read')
  @Get(':id/readiness/snapshots')
  @ApiOperation({
    summary: 'Readiness snapshots of a release (S8-F2), newest first',
    description:
      'Captured when the release is published and on demand. `publishedWithoutSnapshot` marks a release published before snapshots existed.',
  })
  snapshotList(@Param('id') id: string) {
    return this.snapshots.list(id);
  }

  @RequirePermission('analytics.read')
  @Get(':id/readiness/snapshots/:snapshotId')
  @ApiOperation({ summary: 'One readiness snapshot: the frozen view and the settings in force' })
  snapshot(@Param('id') id: string, @Param('snapshotId') snapshotId: string) {
    return this.snapshots.get(id, snapshotId);
  }

  @RequirePermission('releases.manage')
  @Post(':id/readiness/snapshots')
  @HttpCode(201)
  @ApiOperation({ summary: 'Capture a readiness snapshot of an open release now' })
  capture(@Param('id') id: string, @CurrentUser() user: CurrentUserContext) {
    return this.snapshots.capture(id, user.userId);
  }
}
