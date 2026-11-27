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
 * La base qu'ouvre le pilote quand l'URI n'en nomme aucune. C'est elle qui
 * porte la production aujourd'hui : son `MONGO_URI` s'arrête à l'hôte.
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

  const named = databaseNameOf(uri);
  const database = named ?? MONGO_DEFAULT_DATABASE;
  const isProduction = nodeEnv === 'production';
  const isNonProductionDatabase = NON_PRODUCTION_DATABASE.test(database);

  if (isProduction && isNonProductionDatabase) {
    throw new Error(
      `MONGO_URI targets the database "${database}", which is a development or test one, ` +
        'from a production process (NODE_ENV=production). Point the production at its own database.',
    );
  }

  if (!isProduction && !isNonProductionDatabase) {
    const which = named
      ? `the database "${database}"`
      : `no database, so the driver would open "${MONGO_DEFAULT_DATABASE}"`;
    throw new Error(
      `MONGO_URI names ${which}, outside production (NODE_ENV=${nodeEnv ?? 'unset'}). ` +
        'Development and tests run on a database whose name ends with "-dev" or "-test" ' +
        '(nest-mongo-user-dev). To work on the production database on purpose, run with ' +
        'NODE_ENV=production and its URI.',
    );
  }

  return database;
}
