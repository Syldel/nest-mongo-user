import { NestFactory } from '@nestjs/core';
import { colors, promptConfirm, promptSelect } from '@syldel/micro-clack';
import { AppModule } from '../src/app.module';
import { UsersService } from '../src/users/users.service';
import {
  ACCOUNT_ROLES,
  isAccountRole,
  permissionsOfRoles,
  type AccountRole,
} from '../src/auth/permissions/account-roles';
import { pickUser } from './pick-user';

/**
 * ============================================================================
 * 🔑 ACCORDER OU RETIRER UN RÔLE (étape 5d)
 *
 * Le seul chemin qui écrit `User.roles` : aucune route ne le fait, pour qu'un
 * jeton volé — ou signé par un autre détenteur de `JWT_USER_SECRET` — ne
 * puisse pas s'accorder un droit. Les droits que donne chaque rôle :
 * `src/auth/permissions/account-roles.ts`.
 *
 * Le changement agit à la requête suivante : les routes protégées relisent
 * les rôles en base, rien n'attend l'expiration d'un jeton.
 *
 * La base est celle de `MONGO_URI`, nommée au démarrage (« Using MongoDB
 * database … ») ; la production se vise en le disant (`NODE_ENV=production`
 * et son URI dans la même commande, voir `src/database/database-target.ts`).
 * ============================================================================
 */

const describeRoles = (roles: readonly string[]) =>
  roles.length === 0 ? '(none)' : roles.join(', ');

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const usersService = app.get(UsersService);

  const user = await pickUser(usersService);
  if (user === null) {
    await app.close();
    console.log(colors.redText('No account matches: nothing changed.'));
    process.exit(1);
  }
  const userId = user._id.toString();
  console.log(
    colors.cyanText(
      `Account ${user.username} (${user.walletAddress}), id ${userId}`,
    ),
  );

  const stored = await usersService.findRoles(userId);
  const before = permissionsOfRoles(stored);
  const known: AccountRole[] = Array.isArray(stored)
    ? (stored as unknown[]).filter(isAccountRole)
    : [];
  console.log(`Roles: ${describeRoles(known)}`);
  console.log(`Permissions: ${describeRoles(before.permissions)}`);
  // Ils ne donnent rien aujourd'hui ; les réécrire échouerait sur l'`enum`.
  // Toute écriture les retire donc, et le dit avant de demander.
  if (before.unknown.length > 0) {
    console.log(
      colors.yellowText(
        `Unknown roles, giving no permission, removed by any change made here: ${before.unknown.join(', ')}`,
      ),
    );
  }

  const choice = await promptSelect(
    'Change:',
    [
      ...ACCOUNT_ROLES.map((role) =>
        known.includes(role)
          ? { label: `Revoke ${role}`, value: `revoke:${role}` }
          : { label: `Grant ${role}`, value: `grant:${role}` },
      ),
      { label: 'Cancel', value: 'cancel' },
    ],
    ACCOUNT_ROLES.length + 1,
  );
  if (choice === 'cancel') {
    await app.close();
    console.log(colors.yellowText('Nothing changed.'));
    process.exit(1);
  }

  const [action, role] = choice.split(':') as ['grant' | 'revoke', AccountRole];
  const next =
    action === 'grant'
      ? [...known, role]
      : known.filter((current) => current !== role);
  const after = permissionsOfRoles(next);
  console.log(
    colors.cyanText(
      `Roles after: ${describeRoles(next)} · permissions after: ${describeRoles(after.permissions)}`,
    ),
  );

  const proceed = await promptConfirm(
    `${action === 'grant' ? 'Grant' : 'Revoke'} ${role} for ${user.username}?`,
    false,
  );
  if (!proceed) {
    await app.close();
    console.log(colors.yellowText('Nothing changed.'));
    process.exit(1);
  }

  await usersService.setRoles(userId, next);
  // Relu plutôt que supposé : c'est ce que les routes liront.
  const written = permissionsOfRoles(await usersService.findRoles(userId));
  console.log(
    colors.greenText(
      `${user.username}: ${action === 'grant' ? 'granted' : 'revoked'} ${role} at ${new Date().toISOString()}; permissions now: ${describeRoles(written.permissions)}`,
    ),
  );

  await app.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
