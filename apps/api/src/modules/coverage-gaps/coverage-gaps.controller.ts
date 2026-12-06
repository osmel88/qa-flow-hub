import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CoverageGapSettingsInput,
  ListCoverageGapsQuery,
  coverageGapSettingsSchema,
  listCoverageGapsQuerySchema,
} from '@qa-flow-hub/shared';
import { zodBody, zodQuery } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CoverageGapsService } from './coverage-gaps.service';

/** Coverage gap detection (S7-F11). */
@ApiTags('coverage-gaps')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('projects/:projectId/coverage-gaps')
export class CoverageGapsController {
  constructor(private readonly gaps: CoverageGapsService) {}

  @RequirePermission('analytics.read')
  @Get()
  @ApiOperation({ summary: 'Coverage gaps of the project, derived on read' })
  list(
    @Param('projectId') projectId: string,
    @Query(zodQuery(listCoverageGapsQuerySchema)) query: ListCoverageGapsQuery,
  ) {
    return this.gaps.list(projectId, query);
  }

  @RequirePermission('analytics.read')
  @Get('settings')
  @ApiOperation({ summary: 'Coverage gap settings (defaults when never set)' })
  settings(@Param('projectId') projectId: string) {
    return this.gaps.settings(projectId);
  }

  @RequirePermission('risk.manage')
  @Put('settings')
  @ApiOperation({ summary: 'Change the coverage gap settings' })
  update(
    @Param('projectId') projectId: string,
    @Body(zodBody(coverageGapSettingsSchema)) body: CoverageGapSettingsInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.gaps.updateSettings(projectId, body, user.userId);
  }
}
