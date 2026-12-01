import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';

/**
 * `PairProvenance` rangée : un sous-document sans `_id`, ses trois champs
 * requis. `checkPairDocument` l'a contrôlée avant (motif de l'`id`, version
 * entière ≥ 1, nom de la bibliothèque, aucune clé de trop) ; le schéma ne
 * fait qu'échouer bruyamment sur ce qui lui aurait échappé.
 */
@Schema({ _id: false, versionKey: false, id: false })
export class StoredPairProvenance {
  @Prop({ required: true })
  strategyId: string;

  @Prop({ required: true })
  version: number;

  @Prop({ required: true })
  name: string;
}

const StoredPairProvenanceSchema =
  SchemaFactory.createForClass(StoredPairProvenance);

/**
 * Une paire du compte, un document par paire (étape 5a,
 * `hyperliquid-mobile/docs/strategies/strategy-model.md`). Le contrat de
 * l'API est `PairRecord` (`@syldel/trading-shared-types`) ; ce document en
 * est la forme rangée, et `toPairRecord` passe de l'un à l'autre.
 *
 * - **`pairId` et non `id`** : Mongoose donne à chaque document un `id`
 *   virtuel, la chaîne de `_id`. Un champ du même nom serait ambigu à chaque
 *   lecture ; l'API, elle, l'appelle `id`.
 * - **`ownerId` est une simple chaîne**, le `sub` du jeton, sans référence
 *   Mongoose vers `users` : la décision de l'étape 5 (aucune jointure), qui
 *   vaut aussi pour les paires.
 * - **`minimize: false`** : par défaut, Mongoose retire les objets vides à
 *   l'enregistrement. Une stratégie écrite avec `settings: {}` reviendrait
 *   sans — une donnée de l'utilisateur réécrite sans qu'il le sache.
 * - **Aucun `timestamps`** : `storedAt` est la dernière écriture **acceptée**,
 *   posée par le service dans la même opération que la version.
 * - **`provenance`** (étape 5c2, contrat 0.43.0) : le document de la
 *   bibliothèque dont la stratégie a été tirée. Elle reste au compte et à
 *   l'app ; le bot ne la reçoit pas (`exchangePairOf`).
 */
@Schema({
  collection: 'pairs',
  minimize: false,
  versionKey: false,
  id: false,
})
export class Pair {
  @Prop({ required: true })
  pairId: string;

  @Prop({ required: true })
  ownerId: string;

  @Prop({ required: true })
  exchange: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  ratio: number;

  @Prop()
  enabled?: boolean;

  @Prop({ required: true })
  interval: string;

  // Le contenu appartient au bot : rangé tel que l'app l'a écrit.
  @Prop({ type: MongooseSchema.Types.Mixed })
  strategy?: unknown;

  @Prop({ type: StoredPairProvenanceSchema })
  provenance?: StoredPairProvenance;

  @Prop({ required: true })
  version: number;

  @Prop({ required: true })
  createdAt: Date;

  @Prop({ required: true })
  storedAt: Date;
}

export const PairSchema = SchemaFactory.createForClass(Pair);

// L'identité d'une paire, et le nom unique par exchange : deux paires sur le
// même coin se disputeraient la seule position que Hyperliquid tient par coin.
// Jusqu'ici, seul le formulaire de l'app l'empêchait.
PairSchema.index(
  { ownerId: 1, pairId: 1 },
  { unique: true, name: 'owner_pair_id' },
);
PairSchema.index(
  { ownerId: 1, exchange: 1, name: 1 },
  { unique: true, name: 'owner_exchange_name' },
);
