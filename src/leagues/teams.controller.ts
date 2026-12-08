import { Body, Controller, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TeamDto, UpdateTeamDto, updateTeamSchema } from './leagues.dto.js';
import { LeaguesService } from './leagues.service.js';

@ApiTags('teams')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@Controller('v1/teams')
export class TeamsController {
  constructor(private readonly leagues: LeaguesService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'Dono muda o nome do time' })
  @ApiBody({ type: UpdateTeamDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  rename(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body(new ZodPipe(updateTeamSchema)) body: z.infer<typeof updateTeamSchema>,
  ): Promise<TeamDto> {
    return this.leagues.renameTeam(user, id, body.name);
  }
}
