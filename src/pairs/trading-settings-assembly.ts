import {
  exchangePairOf,
  type IExchange,
  type IExchangePair,
  type PairRecord,
} from '@syldel/trading-shared-types';
import type { Pair } from './pair.schema';

/** Ce que `/auth/me` et `/internal/users` rendent, et ce qu'il faut en dire au journal. */
export interface AssembledTradingSettings {
  tradingSettings: Record<string, IExchange>;
  /** Phrases à journaliser en avertissement : chacune est un écart à réparer. */
  warnings: string[];
}

/**
 * `tradingSettings` tel que le bot et l'app l'ont toujours lu, reconstruit
 * depuis ce que le compte range désormais à deux endroits :
 *
 * - les réglages de chaque exchange (`enabled`), restés sur le compte ;
 * - les paires, dans la collection `pairs`, rendues dans la forme
 *   `IExchangePair` exacte (`exchangePairOf`), dans l'ordre reçu — sans la
 *   provenance, qui reste au compte et à l'app (`GET /pairs`).
 *
 * **Le repli** : tant qu'un compte n'a pas été migré, ses paires sont encore
 * dans `tradingSettings.<exchange>.pairs`. Elles sont alors rendues telles
 * quelles, avant celles de la collection, et un avertissement le dit — le bot
 * ne voit pas « zéro paire » entre le déploiement et la migration. Les
 * écritures de paires sont refusées pour un tel compte (`PAIRS_NOT_MIGRATED`),
 * si bien que les deux sources ne peuvent pas porter la même paire.
 * ⚠️ À retirer une fois la migration passée en production.
 *
 * Une paire de la collection dont l'exchange n'existe plus sur le compte est
 * rendue sous une entrée sans `enabled`, et dite : la cacher la ferait
 * disparaître sans un mot.
 */
export function assembleTradingSettings(
  stored: unknown,
  records: readonly PairRecord[],
): AssembledTradingSettings {
  const warnings: string[] = [];
  const tradingSettings: Record<string, IExchange> = {};

  const settings = isPlainObject(stored) ? stored : {};
  if (stored !== undefined && stored !== null && !isPlainObject(stored)) {
    warnings.push(
      'tradingSettings is not an object: served as empty, pairs of the collection only.',
    );
  }

  for (const [exchange, value] of Object.entries(settings)) {
    if (!isPlainObject(value)) {
      warnings.push(
        `tradingSettings.${exchange} is not an object: the exchange is left out.`,
      );
      continue;
    }

    const { pairs: legacy, ...exchangeSettings } = value;
    let legacyPairs: IExchangePair[] = [];
    if (Array.isArray(legacy)) {
      legacyPairs = legacy as IExchangePair[];
      if (legacyPairs.length > 0) {
        warnings.push(
          `${exchange}: ${legacyPairs.length} pair(s) still in tradingSettings, served from there ` +
            'until `npm run migrate:pairs` moves them.',
        );
      }
    } else if (legacy !== undefined) {
      warnings.push(
        `tradingSettings.${exchange}.pairs is not a list: it is left out.`,
      );
    }

    tradingSettings[exchange] = {
      ...exchangeSettings,
      pairs: [...legacyPairs],
    };
  }

  for (const record of records) {
    let entry = tradingSettings[record.exchange];
    if (entry === undefined) {
      warnings.push(
        `${record.exchange}/${record.name}: the account has no such exchange; ` +
          'the pair is served under an entry without an enabled flag.',
      );
      entry = { pairs: [] };
      tradingSettings[record.exchange] = entry;
    }
    entry.pairs.push(exchangePairOf(record));
  }

  return { tradingSettings, warnings };
}

/**
 * Les paires encore rangées à l'ancien emplacement, par exchange. Vide pour
 * un compte migré : la migration retire la clé `pairs` de chaque exchange.
 */
export function legacyPairCount(stored: unknown): number {
  if (!isPlainObject(stored)) return 0;
  let count = 0;
  for (const value of Object.values(stored)) {
    if (isPlainObject(value) && Array.isArray(value.pairs)) {
      count += value.pairs.length;
    }
  }
  return count;
}

/** Le document rangé, dans la forme du contrat. Les dates en ISO 8601, en UTC. */
export function toPairRecord(stored: Pair): PairRecord {
  const record: PairRecord = {
    id: stored.pairId,
    exchange: stored.exchange,
    name: stored.name,
    ratio: stored.ratio,
    interval: stored.interval as PairRecord['interval'],
    version: stored.version,
    createdAt: stored.createdAt.toISOString(),
    storedAt: stored.storedAt.toISOString(),
  };
  if (stored.enabled !== undefined && stored.enabled !== null) {
    record.enabled = stored.enabled;
  }
  if (stored.strategy !== undefined && stored.strategy !== null) {
    record.strategy = stored.strategy as PairRecord['strategy'];
  }
  // Recopiée champ à champ : rien d'autre qu'un sous-document lu pourrait
  // porter n'atteint la réponse.
  if (stored.provenance !== undefined && stored.provenance !== null) {
    const { strategyId, version, name } = stored.provenance;
    record.provenance = { strategyId, version, name };
  }
  return record;
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
