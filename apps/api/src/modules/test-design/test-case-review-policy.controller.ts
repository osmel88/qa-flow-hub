import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  TestCaseReviewSettingsInput,
  testCaseReviewSettingsQuerySchema,
  testCaseReviewSettingsSchema,
} from '@qa-flow-hub/shared';
import { zodBody, zodQuery } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { TestCaseReviewPolicyService } from './test-case-review-policy.service';

/** Project review policy of test cases (S7-F10 debt). */
@ApiTags('test-design')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('test-case-review-settings')
export class TestCaseReviewPolicyController {
  constructor(private readonly policy: TestCaseReviewPolicyService) {}

  @RequirePermission('test_design.read')
  @Get()
  @ApiOperation({ summary: 'Review policy of a project (defaults when never set)' })
  settings(@Query(zodQuery(testCaseReviewSettingsQuerySchema)) query: { projectId: string }) {
    return this.policy.settings(query.projectId);
  }

  @RequirePermission('test_design.manage')
  @Put()
  @ApiOperation({ summary: 'Set the review policy of a project' })
  update(
    @Body(zodBody(testCaseReviewSettingsSchema)) body: TestCaseReviewSettingsInput,
    @CurrentUser() user: CurrentUserContext,
  ) {
    return this.policy.updateSettings(body, user.userId);
  }
}
