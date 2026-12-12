import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';

/**
 * ============================================================================
 * UNE DÉCISION RÉELLE DU BOT : POURQUOI IL EST ENTRÉ OU SORTI
 *
 * Étape 4a de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`),
 * 2026-12-11. Le contrat et sa raison d'être : `BotDecision`, dans
 * `@syldel/trading-shared-types` (`bot-decision.ts`). Ce service range ce que
 * le bot envoie, contrôlé par `checkBotDecisionBatch` : la forme et la taille,
 * jamais le sens d'une règle, qui appartient au bot.
 *
 * Rangée avec l'historique des paires (`PairVersion`) : une décision nomme la
 * version de la paire qui l'a prise, et l'écran de l'étape 5 lira les deux
 * ensemble. Supprimer un compte la supprime avec ses paires.
 *
 * - **`decisionId` et non `id`**, comme `Pair.pairId` : Mongoose donne à chaque
 *   document un `id` virtuel. L'API, elle, l'appelle `id`.
 * - **Unique**, et c'est ce qui rend un renvoi sans danger : le bot renvoie ce
 *   que le service n'a pas acquitté, et un `id` déjà rangé est compté comme
 *   doublon, jamais rangé deux fois.
 * - `cause` et `trace` sont rangées telles que reçues (`Mixed`) : leur forme
 *   vient du moteur du bot, et `minimize: false` garde ce qui est vide.
 * ============================================================================
 */
@Schema({
  collection: 'bot_decisions',
  minimize: false,
  versionKey: false,
  id: false,
})
export class BotDecisionEntry {
  @Prop({ required: true })
  decisionId: string;

  @Prop({ required: true })
  ownerId: string;

  @Prop({ required: true })
  pairId: string;

  @Prop({ required: true })
  pairVersion: number;

  @Prop({ required: true })
  coin: string;

  @Prop({ required: true })
  interval: string;

  @Prop({ required: true, enum: ['enter', 'exit'] })
  action: 'enter' | 'exit';

  @Prop({ required: true, enum: ['LONG', 'SHORT'] })
  side: 'LONG' | 'SHORT';

  @Prop({ required: true })
  decisionCandleTime: number;

  @Prop({ required: true })
  sentAt: number;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  cause: unknown;

  @Prop({ type: MongooseSchema.Types.Mixed, default: null })
  trace: unknown;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  orders: unknown;

  /**
   * `null` sur les deux : le bot n'a jamais su ce que son ordre était devenu
   * (types partagés 0.55.0). Sans `required`, qui refuserait ce `null` : c'est
   * `checkBotDecisionBatch`, avant d'écrire, qui refuse un champ absent ou un
   * `null` sur un seul des deux.
   */
  @Prop({ type: String, default: null })
  filledBase: string | null;

  @Prop({ type: Boolean, default: null })
  fullyFilled: boolean | null;

  @Prop({ required: true })
  sharedTypesVersion: string;

  /** L'instant où ce service l'a rangée : l'écart avec `sentAt` dit un envoi retardé. */
  @Prop({ required: true })
  receivedAt: Date;
}

export const BotDecisionEntrySchema =
  SchemaFactory.createForClass(BotDecisionEntry);

BotDecisionEntrySchema.index(
  { decisionId: 1 },
  { unique: true, name: 'decision_id' },
);
BotDecisionEntrySchema.index(
  { ownerId: 1, pairId: 1, decisionCandleTime: 1 },
  { name: 'owner_pair_candle' },
);
