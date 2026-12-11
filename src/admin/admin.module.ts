import { Module } from '@nestjs/common';
import { CompetitionModule } from '../competition/competition.module.js';
import { RosterModule } from '../roster/roster.module.js';
import { SportsModule } from '../sports/sports.module.js';
import { AdminController } from './admin.controller.js';
import { AdminGuard } from './admin.guard.js';
import { AdminService } from './admin.service.js';

/** Painel dos admins da plataforma (ADMIN_USER_IDS). */
@Module({
  imports: [CompetitionModule, RosterModule, SportsModule],
  controllers: [AdminController],
  providers: [AdminService, AdminGuard],
})
export class AdminModule {}
