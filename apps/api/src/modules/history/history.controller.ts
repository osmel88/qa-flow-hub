import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CoverageGapTrendQuery,
  HistoryRangeQuery,
  coverageGapTrendQuerySchema,
  historyRangeQuerySchema,
} from '@qa-flow-hub/shared';
import { zodQuery } from '../../common/pipes/zod-validation.pipe';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { HistoryService } from './history.service';

/** Historical trends (S8-F2): read-only, from deployment on. */
@ApiTags('history')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('projects/:projectId')
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  @RequirePermission('analytics.read')
  @Get('coverage-gaps/trend')
  @ApiOperation({
    summary: 'Open coverage gaps per day or week (?from&to&granularity), replayed from the events',
  })
  gapTrend(
    @Param('projectId') projectId: string,
    @Query(zodQuery(coverageGapTrendQuerySchema)) query: CoverageGapTrendQuery,
  ) {
    return this.history.gapTrend(projectId, query);
  }

  @RequirePermission('analytics.read')
  @Get('coverage-gaps/:gapId/history')
  @ApiOperation({ summary: 'Gap events of the item a gap id belongs to, oldest first' })
  gapHistory(@Param('projectId') projectId: string, @Param('gapId') gapId: string) {
    return this.history.gapHistory(projectId, gapId);
  }

  @RequirePermission('analytics.read')
  @Get('quality-trend')
  @ApiOperation({
    summary: 'Project quality points, daily values and readiness snapshots of the window',
  })
  qualityTrend(
    @Param('projectId') projectId: string,
    @Query(zodQuery(historyRangeQuerySchema)) query: HistoryRangeQuery,
  ) {
    return this.history.qualityTrend(projectId, query);
  }
}
