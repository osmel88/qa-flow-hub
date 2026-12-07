import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { ProjectionsService } from './projections.service';

/** Read-only operator view of the projections of a project (S8-F1). */
@ApiTags('projections')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('projects/:projectId/projections')
export class ProjectionsController {
  constructor(private readonly projections: ProjectionsService) {}

  @RequirePermission('analytics.read')
  @Get('status')
  @ApiOperation({ summary: 'Stored projections of the project and whether each is fresh' })
  status(@Param('projectId') projectId: string) {
    return this.projections.status(projectId);
  }
}
