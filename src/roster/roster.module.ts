import { Module } from '@nestjs/common';
import { FreeAgencyService } from './free-agency.service.js';
import { MarketService } from './market.service.js';
import { FreeAgencyController, TradesController } from './roster.controller.js';
import { TradesService } from './trades.service.js';

/** Free agency e trocas: tudo o que muda o elenco depois do draft. */
@Module({
  controllers: [FreeAgencyController, TradesController],
  providers: [FreeAgencyService, MarketService, TradesService],
  exports: [MarketService],
})
export class RosterModule {}
