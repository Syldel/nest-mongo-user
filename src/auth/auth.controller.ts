import {
  Controller,
  Post,
  Body,
  Get,
  UseGuards,
  Req,
  Patch,
  ForbiddenException,
  GoneException,
  UseFilters,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { PairsService, type AccountView } from '../pairs/pairs.service';
import { RegisterDto, LoginDto, ChangePasswordDto } from './dto/auth.dto';
import { AuthGuard } from './auth.guard';
import { LoginThrottledFilter } from './login-throttle/login-throttled.filter';
import { PermissionsService } from './permissions/permissions.service';
import type { AccountProfile } from '@syldel/trading-shared-types';

@Controller('auth')
@UseFilters(LoginThrottledFilter)
export class AuthController {
  constructor(
    private authService: AuthService,
    private usersService: UsersService,
    private pairsService: PairsService,
    private permissionsService: PermissionsService,
  ) {}

  @Post('register')
  async register(@Body() dto: RegisterDto) {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('Registration disabled in production');
    }
    return this.authService.register(dto);
  }

  @Post('login')
  async login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @UseGuards(AuthGuard)
  @Patch('password')
  async changePassword(@Req() req: Request, @Body() dto: ChangePasswordDto) {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('Password change is disabled in production');
    }
    return this.authService.changePassword(req.user!.id, dto);
  }

  /**
   * Le compte, ses paires assemblées dans `tradingSettings` sous la forme
   * d'avant l'étape 5a : les écrans de l'app qui lisent les paires ici ne
   * changent pas. Bot Strategies, qui les écrit, lit `GET /pairs`.
   *
   * Et ses droits (étape 5d, `AccountProfile`), pour que l'app n'offre un
   * geste qu'à bon escient — jamais ses rôles, qui ne quittent pas le serveur.
   * La route qui exige un droit le relit elle-même : ce qu'on rend ici
   * n'autorise rien.
   */
  @UseGuards(AuthGuard)
  @Get('me')
  async getProfile(
    @Req() req: Request,
  ): Promise<(AccountView & Pick<AccountProfile, 'permissions'>) | null> {
    const user = await this.usersService.findById(req.user!.id);
    if (user === null) return null;
    const permissions = await this.permissionsService.permissionsOf(
      req.user!.id,
    );
    // Supprimé entre les deux lectures : le compte n'existe plus.
    if (permissions === null) return null;
    return { ...(await this.pairsService.viewOf(user)), permissions };
  }

  /**
   * Retirée le 2026-12-01 (étape 5a). Elle remplaçait tout `tradingSettings`
   * d'un bloc, depuis la copie que l'écran avait chargée : un appareil
   * effaçait sans un mot le réglage fait sur un autre. Elle répond `410` et
   * nomme les routes qui la remplacent, pour qu'un ancien build de l'app
   * échoue bruyamment au lieu d'écraser.
   */
  @UseGuards(AuthGuard)
  @Patch('strategy')
  retiredStrategyRoute(): never {
    throw new GoneException({
      code: 'ROUTE_RETIRED',
      message:
        'PATCH /auth/strategy was retired on 2026-12-01: write each pair with ' +
        'POST /pairs, PUT /pairs/:id and DELETE /pairs/:id, and an exchange switch ' +
        'with PATCH /exchanges/:exchange. Update the app.',
    });
  }
}
