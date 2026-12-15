import type {
  ChartLayoutDocument,
  ChartLayoutRecord,
} from '@syldel/trading-shared-types';
import type { ChartLayout } from './chart-layout.schema';

/** Le chart rangé, rendu sous la forme du contrat : l'app relit ce qu'elle a envoyé. */
export function toChartLayoutRecord(stored: ChartLayout): ChartLayoutRecord {
  return {
    coin: stored.coin,
    interval: stored.interval,
    addedAt: stored.addedAt,
    updatedAt: stored.updatedAt,
    schemaVersion: stored.schemaVersion,
    layout: stored.layout,
    version: stored.version,
    storedAt: stored.storedAt.toISOString(),
    deletedAt: stored.deletedAt ? stored.deletedAt.toISOString() : null,
  };
}

/**
 * Les champs du chart tels qu'ils se rangent. La paire n'en fait pas partie :
 * elle est celle de l'adresse, contrôlée égale à `document.coin` par le
 * contrat. Tous les champs sont obligatoires : un remplacement les réécrit
 * tous, sans rien garder de la version d'avant.
 */
export function storedFieldsOf(
  document: ChartLayoutDocument,
): Pick<
  ChartLayout,
  'interval' | 'addedAt' | 'updatedAt' | 'schemaVersion' | 'layout'
> {
  return {
    interval: document.interval,
    addedAt: document.addedAt,
    updatedAt: document.updatedAt,
    schemaVersion: document.schemaVersion,
    layout: document.layout,
  };
}
