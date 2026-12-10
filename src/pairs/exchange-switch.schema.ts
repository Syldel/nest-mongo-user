import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * ============================================================================
 * UN CHANGEMENT DE L'INTERRUPTEUR D'UN EXCHANGE
 *
 * Étape 2 de l'historique des trades, avec `PairVersion` (2026-12-10). Une
 * paire n'est tradée que si elle **et** son exchange sont activés, et
 * l'interrupteur vit sur le compte (`tradingSettings.<exchange>.enabled`),
 * hors de la paire et de ses versions : il a donc son propre journal.
 *
 * Une ligne par écriture acceptée, avec la valeur d'avant (`from`) lue dans
 * la même opération que l'écriture. L'interrupteur n'a pas de numéro de
 * version ; une ligne perdue se voit quand même, quand le `from` d'une ligne
 * n'est pas le `to` de la précédente.
 *
 * Même règle que pour les versions des paires : un échec du journal ne
 * bloque jamais l'interrupteur (`PairsService.setExchangeEnabled`).
 * ============================================================================
 */
@Schema({ collection: 'exchange_switches', versionKey: false, id: false })
export class ExchangeSwitchEntry {
  /** Le `sub` du jeton : l'`_id` du compte, en chaîne, comme `Pair.ownerId`. */
  @Prop({ required: true })
  ownerId: string;

  @Prop({ required: true })
  exchange: string;

  /** La valeur d'avant ; `null` si l'exchange n'en avait aucune. */
  @Prop({ type: Boolean, default: null })
  from: boolean | null;

  @Prop({ required: true })
  to: boolean;

  @Prop({ required: true })
  at: Date;
}

export const ExchangeSwitchEntrySchema =
  SchemaFactory.createForClass(ExchangeSwitchEntry);

ExchangeSwitchEntrySchema.index(
  { ownerId: 1, exchange: 1, at: 1 },
  { name: 'owner_exchange_at' },
);
