import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';
import { CHART_LAYOUT_TRACE_RETENTION_DAYS } from '@syldel/trading-shared-types';

/**
 * Un chart de la watchlist, un par (`ownerId`, `coin`), jamais d'historique
 * (étape 4b de `hyperliquid-mobile/docs/watchlist/account-sync.md`). Le contrat
 * de l'API est `ChartLayoutRecord` (`@syldel/trading-shared-types`,
 * `chart-layout.ts`) ; ce document en est la forme rangée, et
 * `toChartLayoutRecord` passe de l'un à l'autre.
 *
 * - **la paire est l'identité** : `coin` tel que l'app l'écrit, casse comprise
 *   (`kPEPE` est un nom d'Hyperliquid) — l'index unique compare en binaire, sans
 *   collation ;
 * - **`ownerId` est une simple chaîne**, le `sub` du jeton : aucune référence
 *   vers `users`, qui vit dans une autre base ;
 * - **`layout` est rangé sans être lu** : la configuration du chart appartient
 *   à l'app, qui la fait évoluer sans redéployer le compte ;
 * - **`addedAt` et `updatedAt` sont ceux de l'utilisateur**, en millisecondes ;
 *   l'instant où le compte a rangé le chart est `storedAt` ;
 * - **`deletedAt` est une date ou `null`**, jamais absent : l'index TTL ne
 *   purge que les traces ;
 * - **`minimize: false`** : un objet vide de la configuration revient tel
 *   qu'écrit, et `layout: {}` reste un objet.
 */
@Schema({
  collection: 'chart_layouts',
  minimize: false,
  versionKey: false,
  id: false,
})
export class ChartLayout {
  @Prop({ required: true })
  coin: string;

  @Prop({ required: true })
  ownerId: string;

  @Prop({ required: true })
  interval: string;

  @Prop({ required: true })
  addedAt: number;

  @Prop({ required: true })
  updatedAt: number;

  @Prop({ required: true })
  schemaVersion: number;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  layout: Record<string, unknown>;

  @Prop({ required: true })
  version: number;

  @Prop({ required: true })
  storedAt: Date;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;
}

export const ChartLayoutSchema = SchemaFactory.createForClass(ChartLayout);

// Un chart par paire et par compte : c'est l'index qui le garantit, et qui
// refuse la seconde de deux créations simultanées.
ChartLayoutSchema.index(
  { ownerId: 1, coin: 1 },
  { unique: true, name: 'owner_coin' },
);

// La purge des traces, à la durée de la bibliothèque : MongoDB efface une
// trace `CHART_LAYOUT_TRACE_RETENTION_DAYS` jours après `deletedAt`, et ignore
// les charts vivants (`deletedAt: null`).
ChartLayoutSchema.index(
  { deletedAt: 1 },
  {
    name: 'trace_purge',
    expireAfterSeconds: CHART_LAYOUT_TRACE_RETENTION_DAYS * 24 * 60 * 60,
  },
);
