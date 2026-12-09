import { Module } from '@nestjs/common';
import {
  CompetitionController,
  InternalReplayController,
  InternalRoundsController,
  LineupController,
  MatchupsController,
} from './competition.controller.js';
import { CompetitionService } from './competition.service.js';
import { LineupService } from './lineup.service.js';
import { ReplayService } from './replay.service.js';
import { RoundsClock } from './rounds.clock.js';
import { RoundsService } from './rounds.service.js';

@Module({
  controllers: [
    LineupController,
    CompetitionController,
    MatchupsController,
    InternalRoundsController,
    InternalReplayController,
  ],
  providers: [
    LineupService,
    CompetitionService,
    RoundsService,
    RoundsClock,
    ReplayService,
  ],
  exports: [RoundsService, RoundsClock, ReplayService],
})
export class CompetitionModule {}
