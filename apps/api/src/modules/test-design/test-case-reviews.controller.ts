import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CommentTestCaseReviewInput,
  DecideTestCaseReviewInput,
  SetTestCaseReviewersInput,
  SubmitTestCaseReviewInput,
  commentTestCaseReviewSchema,
  decideTestCaseReviewSchema,
  setTestCaseReviewersSchema,
  submitTestCaseReviewSchema,
} from '@qa-flow-hub/shared';
import { zodBody } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, CurrentUserContext } from '../auth/decorators/current-user.decorator';
import { ProjectScoped } from '../auth/decorators/project-scoped.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { TestCaseReviewsService } from './test-case-reviews.service';

/** Review & approval of test cases (S7-F10). */
@ApiTags('test-design')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@ProjectScoped()
@Controller('test-cases/:id')
export class TestCaseReviewsController {
  constructor(private readonly reviews: TestCaseReviewsService) {}

  @RequirePermission('test_design.read')
  @Get('reviews')
  @ApiOperation({ summary: 'Review state, the open round and every past round' })
  state(@Param('id') id: string) {
    return this.reviews.state(id);
  }

  @RequirePermission('test_design.submit')
  @Get('reviewer-candidates')
  @ApiOperation({ summary: 'Members who may review this case' })
  candidates(@CurrentUser() user: CurrentUserContext, @Param('id') id: string) {
    return this.reviews.candidates(id, user.userId);
  }

  @RequirePermission('test_design.submit')
  @Post('reviews')
  @ApiOperation({ summary: 'Submit the current version for review' })
  submit(
    @CurrentUser() user: CurrentUserContext,
    @Param('id') id: string,
    @Body(zodBody(submitTestCaseReviewSchema)) body: SubmitTestCaseReviewInput,
  ) {
    return this.reviews.submit(id, body, user.userId);
  }

  @RequirePermission('test_design.submit')
  @Put('reviews/current/reviewers')
  @ApiOperation({ summary: 'Replace the reviewers of the open review' })
  setReviewers(
    @CurrentUser() user: CurrentUserContext,
    @Param('id') id: string,
    @Body(zodBody(setTestCaseReviewersSchema)) body: SetTestCaseReviewersInput,
  ) {
    return this.reviews.setReviewers(id, body, user.userId);
  }

  @RequirePermission('test_design.submit')
  @Post('reviews/current/withdraw')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw the open review; the case returns to draft' })
  withdraw(@CurrentUser() user: CurrentUserContext, @Param('id') id: string) {
    return this.reviews.withdraw(id, user.userId);
  }

  @RequirePermission('test_design.approve')
  @Post('reviews/current/decision')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve or request changes as an assigned reviewer' })
  decide(
    @CurrentUser() user: CurrentUserContext,
    @Param('id') id: string,
    @Body(zodBody(decideTestCaseReviewSchema)) body: DecideTestCaseReviewInput,
  ) {
    return this.reviews.decide(id, body, user.userId);
  }

  @RequirePermission('test_design.review')
  @Post('reviews/current/comments')
  @ApiOperation({ summary: 'Comment on the open review' })
  comment(
    @CurrentUser() user: CurrentUserContext,
    @Param('id') id: string,
    @Body(zodBody(commentTestCaseReviewSchema)) body: CommentTestCaseReviewInput,
  ) {
    return this.reviews.comment(id, body, user.userId);
  }
}
