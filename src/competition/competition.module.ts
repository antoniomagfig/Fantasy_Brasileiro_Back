import { Module } from '@nestjs/common';
import {
  CompetitionController,
  InternalRoundsController,
  LineupController,
  MatchupsController,
} from './competition.controller.js';
import { CompetitionService } from './competition.service.js';
import { LineupService } from './lineup.service.js';
import { RoundsClock } from './rounds.clock.js';
import { RoundsService } from './rounds.service.js';

@Module({
  controllers: [
    LineupController,
    CompetitionController,
    MatchupsController,
    InternalRoundsController,
  ],
  providers: [LineupService, CompetitionService, RoundsService, RoundsClock],
  exports: [RoundsService, RoundsClock],
})
export class CompetitionModule {}
