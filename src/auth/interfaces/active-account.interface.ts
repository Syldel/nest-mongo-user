import type { AccountPermission } from '@syldel/trading-shared-types';

/**
 * Le compte tel que la base le décrit, posé sur la requête par
 * `PermissionGuard` après avoir relu ses droits (étape 5d). À préférer à
 * `request.user` dès qu'un nom doit être écrit quelque part : `user.username`
 * vient du jeton, que d'autres services savent signer.
 */
export interface ActiveAccount {
  id: string;
  username: string;
  permissions: AccountPermission[];
}
