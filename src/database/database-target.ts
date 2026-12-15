/**
 * ============================================================================
 * 🧭 QUELLE BASE CE PROCESSUS OUVRE-T-IL
 *
 * Jusqu'au 2026-11-27, le `.env` de développement pointait sur la base de
 * **production** (le cluster Atlas, base `test`), et les tests e2e y créaient
 * puis supprimaient des comptes — chaque écriture réveillant le _watcher_ de
 * production, qui faisait relire tous les comptes au bot de production. Rien
 * ne le montrait : l'URI ne nomme aucune base, et le service ne disait pas
 * laquelle il ouvrait.
 *
 * Depuis, le développement a sa base (`nest-mongo-user-dev`) et son
 * utilisateur Atlas, restreint à elle. Ce contrôle est la seconde barrière :
 * un processus qui n'est pas la production ne démarre que sur une base de
 * développement ou de test, et la production refuse ces dernières. Un
 * passage voulu en production depuis un poste (`set-agent-key` pour la vraie
 * clé, par exemple) se fait en le disant : `NODE_ENV=production` et l'URI de
 * production, dans la même commande.
 * ============================================================================
 */

/**
 * La base qu'ouvre le pilote quand l'URI n'en nomme aucune. Elle a porté la
 * production jusqu'à sa copie vers `nest-mongo-user` (docs/deploy-2026-12.md) :
 * un oubli dans l'URI y menait donc tout droit. Une URI sans nom est refusée
 * partout, production comprise. `test` **nommée** reste permise en production,
 * exprès : c'est le retour en arrière tant que l'ancienne base existe.
 */
export const MONGO_DEFAULT_DATABASE = 'test';

/** Le suffixe d'une base qui n'est pas la production. */
const NON_PRODUCTION_DATABASE = /-(dev|test)$/;

/**
 * Le nom de la base que désigne une URI MongoDB (`mongodb://` ou
 * `mongodb+srv://`), ou `null` si elle n'en nomme aucune. Les identifiants,
 * les hôtes (plusieurs, séparés par des virgules) et les options sont
 * ignorés ; rien de l'URI n'est jamais renvoyé d'autre que ce nom. Un mot de
 * passe valide a son « / » et son « @ » encodés (`%2F`, `%40`) : le premier « / »
 * après le schéma sépare donc toujours les hôtes de la base.
 */
export function databaseNameOf(uri: string): string | null {
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]*\/?([^?]*)/.exec(uri.trim());
  if (!match) {
    throw new Error(
      'MONGO_URI is not a MongoDB connection string (mongodb:// or mongodb+srv://).',
    );
  }
  const name = decodeURIComponent(match[1]);
  return name === '' ? null : name;
}

/**
 * La base que ce processus ouvrira, ou une erreur qui dit pourquoi il ne doit
 * pas l'ouvrir. Le message nomme la base et la règle, jamais l'URI : elle
 * porte le mot de passe.
 */
export function requireDatabaseTarget(
  uri: string | undefined,
  nodeEnv: string | undefined,
): string {
  if (uri === undefined || uri.trim() === '') {
    throw new Error('MONGO_URI is not defined in environment variables');
  }

  const database = databaseNameOf(uri);
  if (database === null) {
    throw new Error(
      `MONGO_URI names no database, so the driver would open "${MONGO_DEFAULT_DATABASE}" without a word. ` +
        'Name it after the host: nest-mongo-user in production, nest-mongo-user-dev in development.',
    );
  }
  const isProduction = nodeEnv === 'production';
  const isNonProductionDatabase = NON_PRODUCTION_DATABASE.test(database);

  if (isProduction && isNonProductionDatabase) {
    throw new Error(
      `MONGO_URI targets the database "${database}", which is a development or test one, ` +
        'from a production process (NODE_ENV=production). Point the production at its own database.',
    );
  }

  if (!isProduction && !isNonProductionDatabase) {
    throw new Error(
      `MONGO_URI names the database "${database}", outside production (NODE_ENV=${nodeEnv ?? 'unset'}). ` +
        'Development and tests run on a database whose name ends with "-dev" or "-test" ' +
        '(nest-mongo-user-dev). To work on the production database on purpose, run with ' +
        'NODE_ENV=production and its URI.',
    );
  }

  return database;
}

/** Un nom de base MongoDB sûr : lettres, chiffres, « _ » et « - », 1 à 63 caractères. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;

/**
 * La base `workspace` (`WORKSPACE_DATABASE`), ouverte avec les identifiants
 * de `MONGO_URI` sous un autre nom (`WORKSPACE_CONNECTION`). Elle s'appelait
 * `strategies` (`STRATEGIES_DATABASE`, étape 5b, 2026-12-01) tant qu'elle ne
 * rangeait que la bibliothèque et la marketplace ; renommée le 2026-12-15 pour
 * recevoir les charts de la watchlist, et **démarrée vide** : rien n'a été
 * copié de `strategies`, décision de l'utilisateur à un stade sans données à
 * garder. Ses modules s'organisent comme un service à venir : l'extraire
 * reviendra à déplacer cette base et à changer une URL.
 *
 * Même règle que la base des comptes — `-dev` ou `-test` hors production,
 * jamais l'un des deux en production —, plus deux refus :
 *
 * - **absente** : le service ne démarre pas. Un repli silencieux sur la base
 *   des comptes défairait la séparation sans que rien ne le dise ;
 * - **la même que celle des comptes** : pour la même raison.
 */
export function requireWorkspaceDatabase(
  name: string | undefined,
  accountsDatabase: string,
  nodeEnv: string | undefined,
): string {
  if (name === undefined || name.trim() === '') {
    throw new Error(
      'WORKSPACE_DATABASE is not defined in environment variables: name the database of the ' +
        'workspace (workspace-dev in development, workspace in production). It replaced ' +
        'STRATEGIES_DATABASE on 2026-12-15.',
    );
  }
  if (!DATABASE_NAME.test(name)) {
    throw new Error(
      `WORKSPACE_DATABASE "${name}" is not a database name: letters, digits, "_" or "-", at most 63.`,
    );
  }
  if (name === accountsDatabase) {
    throw new Error(
      `WORKSPACE_DATABASE names "${name}", the database of the accounts: the workspace ` +
        'keeps a database of its own.',
    );
  }

  const isProduction = nodeEnv === 'production';
  const isNonProductionDatabase = NON_PRODUCTION_DATABASE.test(name);
  if (isProduction && isNonProductionDatabase) {
    throw new Error(
      `WORKSPACE_DATABASE names "${name}", a development or test database, from a production ` +
        'process (NODE_ENV=production).',
    );
  }
  if (!isProduction && !isNonProductionDatabase) {
    throw new Error(
      `WORKSPACE_DATABASE names "${name}", outside production (NODE_ENV=${nodeEnv ?? 'unset'}). ` +
        'Development and tests use a database whose name ends with "-dev" or "-test" (workspace-dev).',
    );
  }
  return name;
}

/**
 * Ce que dit le service quand l'ancienne variable est encore posée : elle n'est
 * plus lue depuis le 2026-12-15. Un avertissement et non un refus — elle ne
 * peut plus rien ouvrir —, mais qui se lit dans le journal de production, pour
 * qu'on la retire au lieu de croire qu'elle compte encore.
 */
export function retiredDatabaseVariableWarning(
  strategiesDatabase: string | undefined,
): string | null {
  if (strategiesDatabase === undefined) return null;
  return (
    `STRATEGIES_DATABASE ("${strategiesDatabase}") is no longer read: the workspace database ` +
    'is named by WORKSPACE_DATABASE since 2026-12-15. Remove the variable.'
  );
}
