import { Module } from '@nestjs/common';
import { CompetitionModule } from '../competition/competition.module.js';
import { DataModule } from '../data/data.module.js';
import { InternalController } from './internal.controller.js';
import { SportsController } from './sports.controller.js';
import { SyncScheduler } from './sync.scheduler.js';
import { SyncService } from './sync.service.js';

@Module({
  imports: [DataModule, CompetitionModule],
  controllers: [SportsController, InternalController],
  providers: [SyncService, SyncScheduler],
})
export class SportsModule {}
