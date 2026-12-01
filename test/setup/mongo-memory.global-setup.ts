import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Les tests e2e démarrent l'AppModule entier, donc une vraie base. Jusqu'au
 * 2026-11-27, c'était celle du `.env` — la **production** : ils y créaient et
 * supprimaient des comptes, et chaque écriture faisait relire tous les comptes
 * au bot de production.
 *
 * Ils ont désormais une base jetable, lancée ici et détruite à la fin : un vrai
 * `mongod` (mongodb-memory-server), en _replica set_ d'un membre, parce que le
 * _watcher_ ouvre un _change stream_ et que les transactions en exigent un.
 *
 * L'URI est posée dans `process.env` avant que l'application ne lise le `.env` :
 * `@nestjs/config` ne recopie une valeur du fichier que si la variable n'existe
 * pas déjà (`assignVariablesToProcess`). Les cibles du webhook sont vidées pour
 * la même raison : sinon, chaque écriture de test réveillerait le bot local.
 */
export default async function globalSetup(): Promise<void> {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  (globalThis as { __MONGO_REPLSET__?: MongoMemoryReplSet }).__MONGO_REPLSET__ =
    replSet;

  process.env.MONGO_URI = replSet.getUri('nest-mongo-user-test');
  // La bibliothèque, sur le même `mongod` en mémoire, dans sa propre base.
  process.env.STRATEGIES_DATABASE = 'strategies-test';
  process.env.WEBHOOK_SYNC_TARGETS = '';
}
