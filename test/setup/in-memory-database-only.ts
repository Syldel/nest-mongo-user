/**
 * Chargé avant chaque fichier e2e : refuse de lancer un test sur une autre base
 * que celle en mémoire de `mongo-memory.global-setup.ts`.
 *
 * Le garde-fou du service (`database-target.ts`) accepte une base `-dev` hors
 * production : un e2e lancé sans la configuration globale — un fichier exécuté
 * seul avec la config de base de Jest, par exemple — écrirait alors dans la
 * base de développement, à côté du vrai compte. Ici, on exige l'hôte local du
 * `mongod` en mémoire et la base de test.
 */
const uri = process.env.MONGO_URI ?? '';

if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/nest-mongo-user-test(\?|$)/.test(uri)) {
  throw new Error(
    'The e2e tests run only on the in-memory database started by ' +
      'test/setup/mongo-memory.global-setup.ts. Run them with `npm run test:e2e`.',
  );
}

// La bibliothèque ouvre une seconde base sur le même `mongod` : elle doit être
// celle de test, sans quoi un `.env` de développement fournirait la sienne.
if (process.env.STRATEGIES_DATABASE !== 'strategies-test') {
  throw new Error(
    'The e2e tests store the strategy library only in "strategies-test", set by ' +
      'test/setup/mongo-memory.global-setup.ts. Run them with `npm run test:e2e`.',
  );
}
