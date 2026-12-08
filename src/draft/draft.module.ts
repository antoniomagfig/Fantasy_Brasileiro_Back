import { Module } from '@nestjs/common';
import { DraftClock } from './draft.clock.js';
import { DraftController, DraftTeamsController } from './draft.controller.js';
import { DraftEvents } from './draft.events.js';
import { DraftService } from './draft.service.js';

@Module({
  controllers: [DraftController, DraftTeamsController],
  providers: [DraftService, DraftEvents, DraftClock],
  exports: [DraftService, DraftClock],
})
export class DraftModule {}
