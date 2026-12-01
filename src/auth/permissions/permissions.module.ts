import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../users/user.schema';
import { PermissionGuard } from './permission.guard';
import { PermissionsService } from './permissions.service';

/**
 * Les droits du compte (étape 5d), à part d'`UserAuthModule` : le jeton se
 * vérifie sans base, les droits se relisent dans la base des comptes. Un
 * module qui protège une route par `@RequirePermission` importe les deux.
 *
 * Le modèle `User` est enregistré ici aussi, comme dans `PairsModule` :
 * `@nestjs/mongoose` réutilise le modèle déjà compilé sur la connexion.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  providers: [PermissionsService, PermissionGuard],
  exports: [PermissionsService, PermissionGuard],
})
export class PermissionsModule {}
