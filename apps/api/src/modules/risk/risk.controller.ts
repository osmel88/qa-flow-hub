import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ListRiskQuery,
  RISK_ENTITY_TYPES,
  RiskEntityType,
  RiskSummaryQuery,
  UpdateRiskAssessmentInput,
  listRiskQuerySchema,
  riskSummaryQuerySchema,
  updateRiskAssessmentSchema,
} from '@qa-flow-hub/shared';
import { z } from 'zod';
import { zodBody, zodQuery } from '../../common/pipes/zod-validation.pipe';
import { NotFoundError } from '../../errors';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { RiskService } from './risk.service';

const entityType = (value: string): RiskEntityType => {
  const parsed = z.enum(RISK_ENTITY_TYPES).safeParse(value);
  if (!parsed.success) {
    throw new NotFoundError('Risk item');
  }
  return parsed.data;
};

/**
 * Risk-based testing (S7-F9): reading needs `analytics.read`; changing the
 * manual inputs (impact, probability, manual level) `risk.manage`.
 */
@ApiTags('risk')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('risk')
export class RiskController {
  constructor(private readonly risk: RiskService) {}

  @RequirePermission('analytics.read')
  @Get()
  @ApiOperation({ summary: 'Risk of requirements, work items and test cases, filtered and sorted' })
  list(@Query(zodQuery(listRiskQuerySchema)) query: ListRiskQuery) {
    return this.risk.list(query);
  }

  @RequirePermission('analytics.read')
  @Get('summary')
  @ApiOperation({ summary: 'Risk counts by level and high/critical gaps of a project' })
  summary(@Query(zodQuery(riskSummaryQuerySchema)) query: RiskSummaryQuery) {
    return this.risk.summary(query.projectId);
  }

  @RequirePermission('analytics.read')
  @Get('test-plans/:id')
  @ApiOperation({ summary: 'Risk coverage of a test plan scope' })
  plan(@Param('id') id: string) {
    return this.risk.planRisk(id);
  }

  @RequirePermission('analytics.read')
  @Get('test-cycles/:id')
  @ApiOperation({ summary: 'Risk coverage of a test cycle scope' })
  cycle(@Param('id') id: string) {
    return this.risk.cycleRisk(id);
  }

  @RequirePermission('analytics.read')
  @Get(':entityType/:entityId')
  @ApiOperation({ summary: 'Risk of one item: score, factors and reasons' })
  get(@Param('entityType') type: string, @Param('entityId') id: string) {
    return this.risk.get(entityType(type), id);
  }

  @RequirePermission('risk.manage')
  @Put(':entityType/:entityId')
  @ApiOperation({ summary: 'Set impact, probability and manual level of one item' })
  update(
    @Param('entityType') type: string,
    @Param('entityId') id: string,
    @Body(zodBody(updateRiskAssessmentSchema)) body: UpdateRiskAssessmentInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.risk.update(entityType(type), id, body, user.userId);
  }
}
