import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateProjectInput,
  PROJECT_CREATOR_ROLES,
  ListProjectsQuery,
  UpdateProjectInput,
  createProjectSchema,
  listProjectsQuerySchema,
  updateProjectSchema,
} from '@qa-flow-hub/shared';
import { zodBody, zodQuery } from '../../common/pipes/zod-validation.pipe';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ProjectsService } from './projects.service';

@ApiTags('projects')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  /**
   * Not `@ProjectScoped`: there is no project yet, so no grant can widen this.
   * Creating projects stays an organization-level decision.
   */
  @Roles(...PROJECT_CREATOR_ROLES)
  @Post()
  @ApiOperation({ summary: 'Create a project' })
  create(@Body(zodBody(createProjectSchema)) body: CreateProjectInput) {
    return this.projects.create(body);
  }

  /**
   * No `@Roles`: every member may call it, and the service returns only the
   * projects visible to them — every project for owners and admins, the
   * granted ones for everybody else.
   */
  @Get()
  @ApiOperation({ summary: 'List projects with filters and pagination' })
  list(@Query(zodQuery(listProjectsQuerySchema)) query: ListProjectsQuery) {
    return this.projects.list(query);
  }

  /** Same visibility as the list: only creators of projects the caller can see. */
  @Get('creators')
  @ApiOperation({ summary: 'People who created the projects visible to the caller' })
  creators() {
    return this.projects.creators();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Project detail' })
  get(@Param('id') id: string) {
    return this.projects.get(id);
  }

  @ProjectScoped()
  @RequirePermission('project.manage')
  @Patch(':id')
  @ApiOperation({ summary: 'Rename a project, or change its description, lead or planned dates' })
  update(@Param('id') id: string, @Body(zodBody(updateProjectSchema)) body: UpdateProjectInput) {
    return this.projects.update(id, body);
  }

  @ProjectScoped()
  @RequirePermission('project.manage')
  @Post(':id/archive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Archive a project, making it read-only' })
  archive(@Param('id') id: string) {
    return this.projects.archive(id);
  }

  @ProjectScoped()
  @RequirePermission('project.manage')
  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({ summary: 'Bring an archived project back' })
  restore(@Param('id') id: string) {
    return this.projects.restore(id);
  }
}
