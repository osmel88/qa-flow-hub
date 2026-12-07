import { Global, Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ProjectionsController } from './projections.controller';
import { ProjectionsRepository } from './projections.repository';
import { ProjectionsService } from './projections.service';
import { ProjectionsWorker } from './projections.worker';

/** Global: flaky, risk and coverage gaps register their builders here. */
@Global()
@Module({
  imports: [ProjectsModule],
  controllers: [ProjectionsController],
  providers: [ProjectionsService, ProjectionsRepository, ProjectionsWorker],
  exports: [ProjectionsService],
})
export class ProjectionsModule {}
