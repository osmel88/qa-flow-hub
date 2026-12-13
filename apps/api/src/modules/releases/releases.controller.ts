import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateReleaseInput,
  ListReleasesQuery,
  ReleasePipelineQuery,
  UpdateReleaseInput,
  createReleaseSchema,
  listReleasesQuerySchema,
  releasePipelineQuerySchema,
  updateReleaseSchema,
} from '@qa-flow-hub/shared';
import { zodBody, zodQuery } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { ReleasePipelineService } from './release-pipeline.service';
import { ReleaseReadinessSnapshotsService } from './release-readiness-snapshots.service';
import { ReleasesService } from './releases.service';

@ApiTags('releases')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('releases')
export class ReleasesController {
  constructor(
    private readonly releases: ReleasesService,
    private readonly pipelines: ReleasePipelineService,
    private readonly snapshots: ReleaseReadinessSnapshotsService,
  ) {}

  @RequirePermission('releases.manage')
  @Post()
  @ApiOperation({ summary: 'Plan a release of a project' })
  create(
    @Body(zodBody(createReleaseSchema)) body: CreateReleaseInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.releases.create(body, user.userId);
  }

  @RequirePermission('releases.read')
  @Get()
  @ApiOperation({ summary: 'List a project’s releases' })
  list(@Query(zodQuery(listReleasesQuerySchema)) query: ListReleasesQuery) {
    return this.releases.list(query);
  }

  @RequirePermission('releases.read')
  @Get(':id')
  @ApiOperation({ summary: 'Get a release' })
  get(@Param('id') id: string) {
    return this.releases.get(id);
  }

  @RequirePermission('releases.read')
  @Get(':id/pipeline')
  @ApiOperation({
    summary: 'Release pipeline: one derived stage per environment, QA and blocking defects',
  })
  pipeline(
    @Param('id') id: string,
    @Query(zodQuery(releasePipelineQuerySchema)) query: ReleasePipelineQuery,
  ) {
    return this.pipelines.pipeline(id, query);
  }

  @RequirePermission('releases.read')
  @Get(':id/summary')
  @ApiOperation({ summary: 'Release dashboard: runs, latest case results, coverage, defects' })
  summary(@Param('id') id: string) {
    return this.releases.summary(id);
  }

  @RequirePermission('releases.read')
  @Get(':id/traceability')
  @ApiOperation({ summary: 'Requirements → cases → latest result in the release' })
  traceability(@Param('id') id: string) {
    return this.releases.traceability(id);
  }

  @RequirePermission('releases.manage')
  @Patch(':id')
  @ApiOperation({ summary: 'Edit a release that is not archived' })
  update(@Param('id') id: string, @Body(zodBody(updateReleaseSchema)) body: UpdateReleaseInput) {
    return this.releases.update(id, body);
  }

  @RequirePermission('releases.manage')
  @Post(':id/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move a planned release to in progress' })
  start(@Param('id') id: string) {
    return this.releases.transition(id, 'in_progress');
  }

  @RequirePermission('releases.manage')
  @Post(':id/release')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Mark a release as shipped; no more runs can be attached',
    description:
      'Stores the readiness snapshot in the same transaction (S8-F2): 503 READINESS_SNAPSHOT_FAILED and no publication when it cannot be captured.',
  })
  ship(@Param('id') id: string, @CurrentUser() user: CurrentUserContext) {
    return this.snapshots.publish(id, user.userId);
  }

  @RequirePermission('releases.manage')
  @Post(':id/archive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Archive a release; its runs and results are kept' })
  archive(@Param('id') id: string) {
    return this.releases.transition(id, 'archived');
  }
}
