import { Module } from '@nestjs/common';
import { CompetitionModule } from '../competition/competition.module.js';
import { DataModule } from '../data/data.module.js';
import { BrasileiraoController } from './brasileirao.controller.js';
import { InternalController } from './internal.controller.js';
import { SportsController } from './sports.controller.js';
import { SyncScheduler } from './sync.scheduler.js';
import { SyncService } from './sync.service.js';

@Module({
  imports: [DataModule, CompetitionModule],
  controllers: [SportsController, BrasileiraoController, InternalController],
  providers: [SyncService, SyncScheduler],
  exports: [SyncService],
})
export class SportsModule {}
