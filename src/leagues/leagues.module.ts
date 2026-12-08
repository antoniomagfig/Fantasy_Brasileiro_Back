import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { LeaguesController } from './leagues.controller.js';
import { LeaguesService } from './leagues.service.js';
import { TeamsController } from './teams.controller.js';

@Module({
  imports: [UsersModule],
  controllers: [LeaguesController, TeamsController],
  providers: [LeaguesService],
})
export class LeaguesModule {}
