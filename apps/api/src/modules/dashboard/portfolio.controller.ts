import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { PortfolioQuery, portfolioQuerySchema } from '@qa-flow-hub/shared';
import type { FastifyReply } from 'fastify';
import { zodQuery } from '../../common/pipes/zod-validation.pipe';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { attachmentDisposition, exportFileName } from '../exports/csv-writer';
import { portfolioCsv } from './portfolio.csv';
import { PortfolioService } from './portfolio.service';

/**
 * Organization analytics (S8-F4). Not `@ProjectScoped`: the service narrows
 * to the projects where the caller holds `analytics.read` (and `data.export`
 * for the CSV), so a hidden or revoked project contributes nothing, not even
 * to the totals.
 */
@ApiTags('analytics')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Organization-Id', required: true })
@Controller('dashboard/organization/portfolio')
export class PortfolioController {
  constructor(private readonly portfolio: PortfolioService) {}

  @RequirePermission('analytics.read')
  @Get()
  @ApiOperation({ summary: 'Portfolio of the projects the caller may analyse' })
  view(@Query(zodQuery(portfolioQuerySchema)) query: PortfolioQuery) {
    return this.portfolio.portfolio(query);
  }

  @RequirePermission('analytics.read', 'data.export')
  @Get('export.csv')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The portfolio table as CSV, with the same filters' })
  async export(
    @Query(zodQuery(portfolioQuerySchema)) query: PortfolioQuery,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const view = await this.portfolio.portfolio(query, { forExport: true });
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', attachmentDisposition(exportFileName('portfolio')))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .header('X-Export-Rows', String(view.projects.length));
    await reply.send(portfolioCsv(view));
  }
}
