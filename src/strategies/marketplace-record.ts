import type {
  PublishedStrategy,
  StrategyBlock,
} from '@syldel/trading-shared-types';
import type { PublishedStrategyVersion } from './published-strategy.schema';

/**
 * Une version publiée rendue sous la forme du contrat, champ par champ.
 *
 * `source` n'est rendu qu'à l'auteur (`viewerId` égal à `authorId`) :
 * l'identifiant d'un document privé ne regarde que son propriétaire.
 * `authorId` ne sort jamais : c'est l'`_id` d'un compte.
 */
export function toPublishedStrategy(
  stored: PublishedStrategyVersion,
  viewerId: string,
): PublishedStrategy {
  const record: PublishedStrategy = {
    publishedId: stored.publishedId,
    version: stored.version,
    name: stored.name,
    description: stored.description,
    block: stored.block as StrategyBlock,
    schemaVersion: stored.schemaVersion,
    author: stored.author,
    publishedAt: stored.publishedAt.toISOString(),
    unpublishedAt: stored.unpublishedAt
      ? stored.unpublishedAt.toISOString()
      : null,
  };
  if (stored.authorId === viewerId) {
    record.source = {
      strategyId: stored.sourceStrategyId,
      version: stored.sourceVersion,
    };
  }
  return record;
}
