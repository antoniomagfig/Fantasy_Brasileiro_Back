import { Module } from '@nestjs/common';
import { DataModule } from '../data/data.module.js';
import { InternalController } from './internal.controller.js';
import { SportsController } from './sports.controller.js';
import { SyncScheduler } from './sync.scheduler.js';
import { SyncService } from './sync.service.js';

@Module({
  imports: [DataModule],
  controllers: [SportsController, InternalController],
  providers: [SyncService, SyncScheduler],
})
export class SportsModule {}
