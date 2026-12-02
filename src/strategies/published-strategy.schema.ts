import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';

/**
 * Une version publiée de la marketplace (étape 5e), **figée** : un document
 * par version, jamais modifié après l'insertion hormis `unpublishedAt`. Le
 * contrat est `PublishedStrategy` (`@syldel/trading-shared-types`,
 * `strategy-marketplace.ts`) ; `toPublishedStrategy` passe de l'un à l'autre.
 *
 * Une collection à part de `strategies` (décidé le 2026-12-02), dans la même
 * base : l'identité (`pub_…` global contre propriétaire + `st_…`), le cycle
 * de vie (figé, dépublié, contre éditable, purgé) et le public (tous les
 * comptes contre le seul propriétaire) n'ont rien en commun. Une seule
 * collection aurait fait filtrer chaque requête et chaque index — l'index de
 * purge des traces, sur `deletedAt`, n'a rien à faire ici.
 *
 * - **Une fiche** est l'ensemble des versions d'un même `publishedId`. Elle
 *   est publiée si sa **dernière** version a `unpublishedAt: null`.
 * - **`authorId` est une simple chaîne**, le `sub` du jeton ; **`author`** est
 *   le nom du compte relu en base au moment de publier, recopié pour que la
 *   marketplace se lise sans consulter `users`.
 * - **`sourceStrategyId`, `sourceVersion`** : le document de la bibliothèque
 *   de l'auteur et la version du compte copiée.
 */
@Schema({
  collection: 'published_strategies',
  minimize: false,
  versionKey: false,
  id: false,
})
export class PublishedStrategyVersion {
  @Prop({ required: true })
  publishedId: string;

  @Prop({ required: true })
  version: number;

  @Prop({ required: true })
  authorId: string;

  @Prop({ required: true })
  author: string;

  @Prop({ required: true })
  sourceStrategyId: string;

  @Prop({ required: true })
  sourceVersion: number;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  description: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  block: unknown;

  @Prop({ required: true })
  schemaVersion: number;

  @Prop({ required: true })
  publishedAt: Date;

  @Prop({ type: Date, default: null })
  unpublishedAt: Date | null;
}

export const PublishedStrategyVersionSchema = SchemaFactory.createForClass(
  PublishedStrategyVersion,
);

// Une version par rang dans une fiche. Il sert surtout aux tris (la dernière
// version d'une fiche) : son unicité découle déjà de `source_version`, puisqu'un
// `publishedId` n'est repris que du même document source — la retirer ne fait
// tomber aucun test (mesuré le 2026-12-02). Gardée pour qu'une fiche écrite à
// la main hors de cette règle échoue à l'insertion au lieu de se dédoubler.
PublishedStrategyVersionSchema.index(
  { publishedId: 1, version: -1 },
  { unique: true, name: 'published_version' },
);

// Une fiche par document source : deux premières publications simultanées
// du même document, qui tireraient chacune un `publishedId`, ne passent pas
// toutes les deux au rang 1.
PublishedStrategyVersionSchema.index(
  { authorId: 1, sourceStrategyId: 1, version: -1 },
  { unique: true, name: 'source_version' },
);
