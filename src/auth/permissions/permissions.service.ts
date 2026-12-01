import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import type { AccountPermission } from '@syldel/trading-shared-types';
import { User } from '../../users/user.schema';
import { permissionsOfRoles } from './account-roles';

/**
 * Les droits d'un compte, **relus en base à chaque appel**.
 *
 * ⚠️ Jamais lus dans le jeton : `JWT_USER_SECRET` est partagé avec le gateway
 * et le bot, et le bot signe lui-même des jetons utilisateur
 * (`docs/service-tokens.md`). Un rôle écrit dans le jeton pourrait donc être
 * fabriqué par un autre service. Relire en base fait aussi qu'un rôle retiré
 * cesse d'agir à la requête suivante, sans attendre l'expiration du jeton.
 * Le coût : une lecture d'un champ, sur les seules routes qui exigent un droit
 * et sur `/auth/me`.
 */
@Injectable()
export class PermissionsService {
  private readonly logger = new Logger(PermissionsService.name);

  constructor(@InjectModel(User.name) private userModel: Model<User>) {}

  /** Les droits du compte, ou `null` s'il n'existe pas. */
  async permissionsOf(userId: string): Promise<AccountPermission[] | null> {
    return (await this.accessOf(userId))?.permissions ?? null;
  }

  /**
   * Le compte tel que la base le nomme, et ses droits ; `null` s'il n'existe
   * pas : un jeton valide dont le compte a été supprimé, ou dont le `sub` ne
   * désigne aucun compte.
   *
   * Le nom vient de la base, jamais du jeton : un journal de refus qui
   * nommerait le `username` du jeton nommerait ce que son signataire a écrit
   * (vu dans le test e2e le 2026-12-01).
   */
  async accessOf(
    userId: string,
  ): Promise<{ username: string; permissions: AccountPermission[] } | null> {
    if (!isValidObjectId(userId)) return null;

    // `roles` est en `select: false` : il ne sort que nommé dans la projection,
    // et seulement ici et dans le script qui l'écrit.
    const stored = await this.userModel
      .findById(userId)
      .select('roles username')
      .lean<{ roles?: unknown; username?: string }>()
      .exec();
    if (stored === null) return null;

    const { permissions, unknown } = permissionsOfRoles(stored.roles);
    if (unknown.length > 0) {
      this.logger.warn(
        `[${stored.username ?? userId}] unknown roles ignored, they give no permission: ${unknown.join(', ')}`,
      );
    }
    return { username: stored.username ?? userId, permissions };
  }
}
