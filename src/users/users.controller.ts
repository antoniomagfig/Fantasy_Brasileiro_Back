import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiNoContentResponse,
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
import {
  MeDto,
  ProfileDto,
  PushTokenBodyDto,
  PushTokenDto,
  pushTokenSchema,
  UpdateMeDto,
  updateMeSchema,
} from './users.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  type: ApiErrorDto,
  description: 'JWT ausente ou inválido',
})
@Controller('v1/me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Perfil e ligas do usuário' })
  @ApiOkResponse({ type: MeDto })
  me(@CurrentUser() user: AuthUser): Promise<MeDto> {
    return this.users.me(user);
  }

  @Patch()
  @ApiOperation({ summary: 'Muda nome, foto ou fuso' })
  @ApiBody({ type: UpdateMeDto })
  @ApiOkResponse({ type: ProfileDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  update(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(updateMeSchema)) body: z.infer<typeof updateMeSchema>,
  ): Promise<ProfileDto> {
    return this.users.update(user, body);
  }

  @Post('push-tokens')
  @ApiOperation({ summary: 'Registra o token do Expo do aparelho' })
  @ApiBody({ type: PushTokenBodyDto })
  @ApiOkResponse({ type: PushTokenDto })
  @HttpCode(200)
  registerPushToken(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(pushTokenSchema)) body: z.infer<typeof pushTokenSchema>,
  ): Promise<PushTokenDto> {
    return this.users.registerPushToken(user, body);
  }

  @Delete('push-tokens/:token')
  @ApiOperation({ summary: 'Remove o token no logout' })
  @ApiNoContentResponse()
  @HttpCode(204)
  removePushToken(
    @CurrentUser() user: AuthUser,
    @Param('token') token: string,
  ): Promise<void> {
    return this.users.removePushToken(user, token);
  }
}
