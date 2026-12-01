import type {
  StrategyBlock,
  StrategyLibraryDocument,
  StrategyLibraryRecord,
} from '@syldel/trading-shared-types';
import type { Strategy } from './strategy.schema';

/**
 * Le document rangé, rendu sous la forme du contrat. `description` n'apparaît
 * que si elle a été écrite : un champ absent à l'écriture reste absent à la
 * lecture, pour que l'app relise ce qu'elle a envoyé.
 */
export function toStrategyRecord(stored: Strategy): StrategyLibraryRecord {
  const record: StrategyLibraryRecord = {
    id: stored.strategyId,
    name: stored.name,
    block: stored.block as StrategyBlock,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    schemaVersion: stored.schemaVersion,
    version: stored.version,
    storedAt: stored.storedAt.toISOString(),
    deletedAt: stored.deletedAt ? stored.deletedAt.toISOString() : null,
  };
  if (stored.description !== undefined && stored.description !== null) {
    record.description = stored.description;
  }
  return record;
}

/**
 * Les champs du document tels qu'ils se rangent. L'`id` n'en fait pas partie :
 * il est celui du chemin, contrôlé égal à `document.id` par le contrat.
 */
export function storedFieldsOf(
  document: StrategyLibraryDocument,
): Pick<
  Strategy,
  'name' | 'block' | 'createdAt' | 'updatedAt' | 'schemaVersion'
> & { description?: string } {
  const fields: Pick<
    Strategy,
    'name' | 'block' | 'createdAt' | 'updatedAt' | 'schemaVersion'
  > & { description?: string } = {
    name: document.name,
    block: document.block,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    schemaVersion: document.schemaVersion,
  };
  if (document.description !== undefined) {
    fields.description = document.description;
  }
  return fields;
}

/**
 * Le paramètre `expectedVersion` d'une suppression, arrivé en chaîne :
 * converti s'il n'est fait que de chiffres, rendu tel quel sinon, pour que
 * `3abc` ou `3.0` soient refusés par le contrôle du contrat et non lus.
 */
export function versionParamOf(raw: unknown): unknown {
  return typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw;
}
