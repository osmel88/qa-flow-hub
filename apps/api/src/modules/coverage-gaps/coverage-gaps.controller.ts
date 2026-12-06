import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AcceptCoverageGapInput,
  CoverageGapSettingsInput,
  acceptCoverageGapSchema,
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

  @RequirePermission('analytics.read')
  @Get('acceptances')
  @ApiOperation({ summary: 'Acceptance history (active, expired and revoked)' })
  acceptances(@Param('projectId') projectId: string, @Query('gapId') gapId?: string) {
    return this.gaps.acceptanceHistory(projectId, gapId);
  }

  @RequirePermission('risk.manage')
  @Post('acceptances')
  @ApiOperation({ summary: 'Accept a known gap with a justification; the gap stays visible' })
  accept(
    @Param('projectId') projectId: string,
    @Body(zodBody(acceptCoverageGapSchema)) body: AcceptCoverageGapInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.gaps.accept(projectId, body, user.userId);
  }

  @RequirePermission('risk.manage')
  @Delete('acceptances/:acceptanceId')
  @ApiOperation({ summary: 'Revoke an acceptance; the row is kept as history' })
  revoke(
    @Param('projectId') projectId: string,
    @Param('acceptanceId') acceptanceId: string,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.gaps.revoke(projectId, acceptanceId, user.userId);
  }
}
