import type { AccountPermission } from '@syldel/trading-shared-types';

/**
 * ============================================================================
 * 🔑 LES RÔLES ET CE QU'ILS DONNENT (étape 5d)
 *
 * Décidé le 2026-11-23 (`hyperliquid-mobile/docs/strategies/strategy-model.md`,
 * « Publier : un rôle et des droits ») :
 *
 * - le compte porte des **rôles** (`User.roles`), écrits par
 *   `scripts/set-roles.ts` et **jamais par une route** ;
 * - la table rôle → droits est **ici, dans le code**, pas en base : des droits
 *   en base seraient prématurés pour un seul rôle ;
 * - une route se protège par **droit** (`@RequirePermission`), jamais par
 *   rôle : ajouter un rôle ou un droit ne touche pas aux routes.
 *
 * Les rôles ne quittent pas le serveur ; `/auth/me` rend les droits.
 * ============================================================================
 */

/** Les rôles que le schéma accepte à l'écriture. */
export const ACCOUNT_ROLES = ['admin'] as const;

export type AccountRole = (typeof ACCOUNT_ROLES)[number];

/**
 * Ce que chaque rôle donne. Typé sur `AccountPermission` (le contrat) : un droit
 * mal orthographié ici ne compile pas, et ne serait donc jamais exigé par une
 * route sous un autre nom que celui que l'app demande.
 */
export const ROLE_PERMISSIONS: {
  readonly [R in AccountRole]: readonly AccountPermission[];
} = {
  admin: ['strategy:publish', 'strategy:unpublish'],
};

/** Les droits que donnent des rôles rangés, et ce qui n'a pas pu être lu. */
export interface RoleReading {
  /** Sans doublon, dans l'ordre de la table. */
  permissions: AccountPermission[];
  /**
   * Ce que la base porte et qui n'est pas un rôle connu : un rôle écrit à la
   * main dans Atlas, ou par une version plus récente du service avant un
   * retour en arrière. Il ne donne **aucun** droit, et l'appelant le journalise
   * — le taire ferait croire à un droit retiré sans raison.
   */
  unknown: string[];
}

/**
 * Les droits que donnent les rôles d'un compte, tels que la base les rend.
 *
 * `undefined` et `null` valent « aucun rôle » : un compte créé avant l'étape
 * 5d n'a pas le champ, et une lecture `lean()` n'applique pas le défaut du
 * schéma. Tout le reste qui n'est pas un tableau de rôles connus est refusé
 * par défaut, et nommé.
 */
export function permissionsOfRoles(stored: unknown): RoleReading {
  if (stored === undefined || stored === null) {
    return { permissions: [], unknown: [] };
  }
  if (!Array.isArray(stored)) {
    return { permissions: [], unknown: [JSON.stringify(stored)] };
  }

  const granted = new Set<AccountPermission>();
  const unknown: string[] = [];
  for (const role of stored as unknown[]) {
    if (!isAccountRole(role)) {
      unknown.push(typeof role === 'string' ? role : JSON.stringify(role));
      continue;
    }
    for (const permission of ROLE_PERMISSIONS[role]) granted.add(permission);
  }

  // L'ordre de la table, pas celui des rôles rangés : la même réponse pour les
  // mêmes droits, quel que soit l'ordre dans lequel le script les a accordés.
  const order = ACCOUNT_ROLES.flatMap((role) => ROLE_PERMISSIONS[role]);
  const permissions = [...new Set(order)].filter((p) => granted.has(p));
  return { permissions, unknown };
}

export function isAccountRole(value: unknown): value is AccountRole {
  return (
    typeof value === 'string' &&
    (ACCOUNT_ROLES as readonly string[]).includes(value)
  );
}
