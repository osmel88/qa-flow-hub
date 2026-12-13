import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UpdateProjectQualitySettingsInput,
  updateProjectQualitySettingsSchema,
} from '@qa-flow-hub/shared';
import { zodBody } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { QualitySettingsService } from './quality-settings.service';

/** Project quality configuration (S8-F3). */
@ApiTags('quality-settings')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('projects/:projectId/quality-settings')
export class QualitySettingsController {
  constructor(private readonly quality: QualitySettingsService) {}

  @RequirePermission('analytics.read')
  @Get()
  @ApiOperation({ summary: 'Readiness, flaky and QA metrics settings (defaults when never set)' })
  get(@Param('projectId') projectId: string) {
    return this.quality.settings(projectId);
  }

  @RequirePermission('risk.manage')
  @Put()
  @ApiOperation({ summary: 'Replace the quality configuration (409 on a stale version)' })
  update(
    @Param('projectId') projectId: string,
    @Body(zodBody(updateProjectQualitySettingsSchema)) body: UpdateProjectQualitySettingsInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.quality.update(projectId, body, user.userId);
  }
}
