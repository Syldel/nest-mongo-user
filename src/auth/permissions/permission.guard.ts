import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
  applyDecorators,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type {
  AccountPermission,
  PermissionRequiredBody,
} from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth.guard';
import { PermissionsService } from './permissions.service';

const REQUIRED_PERMISSION = 'requiredPermission';

/**
 * Réserve une route aux comptes qui ont ce droit : le jeton utilisateur
 * (`AuthGuard`), puis le droit relu en base (`PermissionGuard`), dans cet
 * ordre. Le module du contrôleur importe `UserAuthModule` et
 * `PermissionsModule`.
 */
export const RequirePermission = (permission: AccountPermission) =>
  applyDecorators(
    SetMetadata(REQUIRED_PERMISSION, permission),
    UseGuards(AuthGuard, PermissionGuard),
  );

/** Le refus, avec le corps du contrat : l'écran nomme ce qui manque. */
export function permissionRequired(
  permission: AccountPermission,
): ForbiddenException {
  const body: PermissionRequiredBody = {
    code: 'PERMISSION_REQUIRED',
    permission,
    message: `This account does not have the "${permission}" permission.`,
  };
  return new ForbiddenException(body);
}

/**
 * Refusé par défaut : sans droit déclaré sur la route, sans utilisateur
 * authentifié, sans compte, ou sans le droit, la route ne s'exécute pas.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger(PermissionGuard.name);

  constructor(
    private reflector: Reflector,
    private permissions: PermissionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<
      AccountPermission | undefined
    >(REQUIRED_PERMISSION, [context.getHandler(), context.getClass()]);
    // Une erreur de programmation, pas un refus : un `500` qui la nomme, plutôt
    // qu'un `403` qu'on chercherait du côté des rôles.
    if (required === undefined) {
      throw new Error(
        `PermissionGuard on ${context.getClass().name}.${context.getHandler().name} without a required permission: use @RequirePermission.`,
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    // `AuthGuard` passe avant et pose `request.user` ; son absence est un
    // ordre de gardes inversé, refusé plutôt que deviné.
    const user = request.user;
    if (!user) throw new UnauthorizedException('Token missing');

    const access = await this.permissions.accessOf(user.id);
    if (access === null) throw new UnauthorizedException('Unknown account');

    if (!access.permissions.includes(required)) {
      // Le nom relu en base et l'id du jeton, jamais le `username` du jeton.
      this.logger.warn(
        `[${access.username} ${user.id}] refused ${request.method} ${request.path}: "${required}" permission required`,
      );
      throw permissionRequired(required);
    }
    // Pour la route : le nom relu en base, à écrire à la place de celui du
    // jeton (l'auteur d'une stratégie publiée, par exemple).
    request.account = { id: user.id, ...access };
    return true;
  }
}
