import { type DynamicModule, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { JobRunner } from './job-runner.service';
import { JobsModule } from './jobs.module';
import { DEFAULT_JOBS_TIMINGS, JOBS_TIMINGS, type JobsTimings } from './jobs-timings';
import { OutboxRelay } from './outbox-relay.service';
import { ReaperService } from './reaper.service';
import { RetentionService } from './retention.service';
import { SchedulerService } from './scheduler.service';
import { SecretRotationService } from './secret-rotation.service';
import { WorkerLifecycle } from './worker-lifecycle.service';

/** Worker-only: relay, runner, scheduler. Needs the (global) MessagingModule. */
@Module({})
export class JobsWorkerModule {
  static forRoot(timings: Partial<JobsTimings> = {}): DynamicModule {
    return {
      module: JobsWorkerModule,
      imports: [DiscoveryModule, JobsModule],
      providers: [
        { provide: JOBS_TIMINGS, useValue: { ...DEFAULT_JOBS_TIMINGS, ...timings } },
        OutboxRelay,
        JobRunner,
        ReaperService,
        RetentionService,
        SchedulerService,
        SecretRotationService,
        WorkerLifecycle,
      ],
      exports: [
        JobRunner,
        OutboxRelay,
        ReaperService,
        RetentionService,
        SchedulerService,
        SecretRotationService,
        WorkerLifecycle,
      ],
    };
  }
}
