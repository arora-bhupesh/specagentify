import { Controller, Get } from '@nestjs/common';
import type { AuthUser } from '@specagentify/shared';
import { CurrentPrincipal, CurrentUser } from './current-user.decorator';
import { AuthService } from './auth.service';
import type { Principal } from './principal';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('me')
  async me(
    @CurrentUser() user: AuthUser,
    @CurrentPrincipal() principal: Principal,
  ): Promise<AuthUser> {
    return this.authService.getOrCreateUser(user, principal);
  }
}
