import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';
import {
  STRATEGY_TRACE_RETENTION_DAYS,
  type StrategyForkOrigin,
} from '@syldel/trading-shared-types';

/**
 * Le nom de la connexion du module `strategies`, ouverte sur sa propre base
 * (`STRATEGIES_DATABASE`). Tout modèle et toute injection du module le
 * nomment : un modèle enregistré sans lui irait dans la base des comptes.
 */
export const STRATEGIES_CONNECTION = 'strategies';

/**
 * La version publiée dont une copie est issue (`StrategyForkOrigin`, étape
 * 5e). Un sous-schéma explicite, `_id: false`, chaque champ requis : un
 * `forkedFrom` partiel est refusé à l'écriture au lieu d'être rangé à moitié.
 */
const StoredForkOriginSchema = new MongooseSchema(
  {
    publishedId: { type: String, required: true },
    version: { type: Number, required: true },
    name: { type: String, required: true },
    author: { type: String, required: true },
  },
  { _id: false },
);

/**
 * Un document de la bibliothèque, un par (`ownerId`, `strategyId`), jamais
 * d'historique (étape 5b). Le contrat de l'API est `StrategyLibraryRecord`
 * (`@syldel/trading-shared-types`) ; ce document en est la forme rangée, et
 * `toStrategyRecord` passe de l'un à l'autre.
 *
 * - **`strategyId` et non `id`** : Mongoose donne à chaque document un `id`
 *   virtuel, comme pour les paires.
 * - **`ownerId` est une simple chaîne**, le `sub` du jeton : aucune référence
 *   vers `users`, qui vit dans une autre base.
 * - **`createdAt` et `updatedAt` sont ceux de l'édition**, en millisecondes,
 *   tels que l'app les écrit ; ce ne sont pas des `timestamps` Mongoose.
 *   L'instant où le compte a rangé le document est `storedAt`.
 * - **`deletedAt` est une date ou `null`**, jamais absent : l'index TTL ne
 *   purge que les documents où il est une date, c'est-à-dire les traces.
 * - **`minimize: false`** : un `settings: {}` du bloc revient tel qu'écrit.
 */
@Schema({
  collection: 'strategies',
  minimize: false,
  versionKey: false,
  id: false,
})
export class Strategy {
  @Prop({ required: true })
  strategyId: string;

  @Prop({ required: true })
  ownerId: string;

  @Prop({ required: true })
  name: string;

  @Prop()
  description?: string;

  // Le contenu appartient au bot : rangé tel que l'app l'a écrit, brouillon compris.
  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  block: unknown;

  @Prop({ required: true })
  createdAt: number;

  @Prop({ required: true })
  updatedAt: number;

  @Prop({ required: true })
  schemaVersion: number;

  @Prop({ required: true })
  version: number;

  @Prop({ required: true })
  storedAt: Date;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  @Prop({ type: StoredForkOriginSchema, required: false })
  forkedFrom?: StrategyForkOrigin;
}

export const StrategySchema = SchemaFactory.createForClass(Strategy);

StrategySchema.index(
  { ownerId: 1, strategyId: 1 },
  { unique: true, name: 'owner_strategy_id' },
);

// La purge des traces (décidé le 2026-12-01) : MongoDB efface un document
// `STRATEGY_TRACE_RETENTION_DAYS` jours après sa date `deletedAt`, et ignore
// ceux où elle vaut `null` — les documents vivants ne sont jamais touchés.
// La tâche de fond passe environ toutes les 60 secondes : une trace peut
// survivre un peu au délai, jamais partir avant.
StrategySchema.index(
  { deletedAt: 1 },
  {
    name: 'trace_purge',
    expireAfterSeconds: STRATEGY_TRACE_RETENTION_DAYS * 24 * 60 * 60,
  },
);
