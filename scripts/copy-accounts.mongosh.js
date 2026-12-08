/* global db, EJSON, print */
/**
 * Copie les comptes de production de `test` vers `nest-mongo-user`
 * (docs/deploy-2026-12.md), avec `mongosh "<URI de production>" --file …`.
 *
 * `test` est seulement lue. `$out` **remplace** la collection d'arrivée : la
 * copie se relance tant que le service n'a pas basculé, et se refuse ensuite,
 * quand la nouvelle base porte une écriture que l'ancienne n'a pas. Les index
 * sont recréés par le service à son démarrage. Seul `users` est copié : les
 * verrous de connexion (`login_throttles`) repartent de zéro.
 *
 * À supprimer avec la base `test`.
 */
const source = db.getSiblingDB('test');
const target = db.getSiblingDB('nest-mongo-user');

const accounts = source.users.find().sort({ _id: 1 }).toArray();
if (accounts.length === 0) {
  throw new Error('"test" holds no account: nothing copied.');
}

const sourceDates = new Map(
  accounts.map((account) => [String(account._id), account.updatedAt]),
);
const newer = target.users
  .find()
  .toArray()
  .filter((account) => !(account.updatedAt <= sourceDates.get(String(account._id))));
const pairs = target.pairs.countDocuments();
if (newer.length > 0 || pairs > 0) {
  throw new Error(
    `"nest-mongo-user" is already in use (${newer.length} account(s) written there since the copy, ` +
      `${pairs} pair(s)): nothing copied, a copy would erase that.`,
  );
}

source.users.aggregate([{ $out: { db: 'nest-mongo-user', coll: 'users' } }]);

const copied = target.users.find().sort({ _id: 1 }).toArray();
if (EJSON.stringify(copied) !== EJSON.stringify(accounts)) {
  throw new Error('The copy differs from "test": do not switch, run it again.');
}
print(`Copied ${copied.length} account(s) from "test" to "nest-mongo-user", identical.`);
for (const account of copied) {
  const pairsHeld = Object.entries(account.tradingSettings ?? {}).map(
    ([exchange, settings]) => `${exchange} ${settings?.pairs?.length ?? 0}`,
  );
  print(
    `- ${account.username}: agent key ${account.agentKey ? 'present' : 'absent'}, ` +
      `pairs in tradingSettings: ${pairsHeld.join(', ') || 'none'}`,
  );
}
