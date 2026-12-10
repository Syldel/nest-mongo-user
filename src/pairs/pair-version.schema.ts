import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Pair } from './pair.schema';

/** Ce qui a mis fin à une version : une écriture qui l'a remplacée, ou la suppression de la paire. */
export type PairVersionEnd = 'replaced' | 'deleted';

/**
 * ============================================================================
 * UNE VERSION D'UNE PAIRE QUI N'EST PLUS LA VERSION COURANTE
 *
 * Étape 2 de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`,
 * « l'historique et l'explication des trades du bot »), 2026-12-10. Quelle
 * stratégie tournait, dans quelle version, de quand à quand : un historique ne
 * se reconstitue pas après coup, il s'enregistre.
 *
 * Le modèle est celui des tables temporelles de SQL Server (« system-versioned
 * temporal tables », doc Microsoft lue en brut le 2026-12-10) : la version
 * courante reste dans `pairs`, et chaque version **remplacée ou supprimée** est
 * copiée ici, entière, avec la période où elle a été la version courante :
 *
 * - **`storedAt`** (repris de `Pair`) en ouvre la période ;
 * - **`validTo`** la ferme — le `storedAt` de la version suivante, ou
 *   l'instant de la suppression.
 *
 * Une période se lit donc `[storedAt, validTo)`, et la version courante
 * `[storedAt, maintenant)`.
 *
 * ⚠️ **Un écart voulu avec SQL Server**, qui écrit l'historique dans la même
 * transaction que la ligne. Ici, l'archive suit l'écriture et son échec est
 * rattrapé (`PairsService`) : désactiver une paire ne doit **jamais** dépendre
 * de l'archive. Une version perdue se voit — les versions d'une paire se suivent
 * sans trou —, et son contenu est écrit en entier dans le journal d'erreurs.
 *
 * ⚠️ L'historique commence au déploiement de ce code. Une paire en version 7 à
 * ce moment n'a pas d'archive pour les versions 1 à 6 : sa première version
 * archivée sera la 7.
 * ============================================================================
 */
@Schema({
  collection: 'pair_versions',
  minimize: false,
  versionKey: false,
  id: false,
})
export class PairVersion extends Pair {
  @Prop({ required: true })
  validTo: Date;

  @Prop({ required: true, enum: ['replaced', 'deleted'] })
  endedBy: PairVersionEnd;
}

export const PairVersionSchema = SchemaFactory.createForClass(PairVersion);

// Une version ne s'archive qu'une fois : un second document pour la même
// version voudrait dire deux contenus pour un seul numéro.
PairVersionSchema.index(
  { ownerId: 1, pairId: 1, version: 1 },
  { unique: true, name: 'owner_pair_version' },
);
