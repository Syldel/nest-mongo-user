import {
  botPairOf,
  type BotExchange,
  type IExchange,
  type IExchangePair,
  type PairRecord,
} from '@syldel/trading-shared-types';
import type { Pair } from './pair.schema';

/** Ce que `/auth/me` et `/internal/users` rendent, et ce qu'il faut en dire au journal. */
export interface AssembledTradingSettings<E> {
  tradingSettings: Record<string, E>;
  /** Phrases à journaliser en avertissement : chacune est un écart à réparer. */
  warnings: string[];
}

/** Un exchange rangé sur le compte : ses réglages, et les paires encore à l'ancien emplacement. */
interface StoredExchange {
  settings: Record<string, unknown>;
  legacy: IExchangePair[];
}

/**
 * `tradingSettings` tel que **l'app** le lit sur `/auth/me`, reconstruit
 * depuis ce que le compte range désormais à deux endroits :
 *
 * - les réglages de chaque exchange (`enabled`), restés sur le compte ;
 * - les paires, dans la collection `pairs`, rendues par `botPairOf` dans
 *   l'ordre reçu — avec leur `id` et leur `version` depuis 0.49.0, sans la
 *   provenance, qui reste dans `GET /pairs`.
 *
 * **Le repli** : tant qu'un compte n'a pas été migré, ses paires sont encore
 * dans `tradingSettings.<exchange>.pairs`. Elles sont alors rendues telles
 * quelles, avant celles de la collection, et un avertissement le dit. Les
 * écritures de paires sont refusées pour un tel compte (`PAIRS_NOT_MIGRATED`),
 * si bien que les deux sources ne peuvent pas porter la même paire.
 * ⚠️ Le bot, lui, ne reçoit plus ce repli depuis le 2026-12-10 :
 * `assembleBotTradingSettings`.
 *
 * Une paire de la collection dont l'exchange n'existe plus sur le compte est
 * rendue sous une entrée sans `enabled`, et dite : la cacher la ferait
 * disparaître sans un mot.
 */
export function assembleTradingSettings(
  stored: unknown,
  records: readonly PairRecord[],
): AssembledTradingSettings<IExchange> {
  const warnings: string[] = [];
  const tradingSettings: Record<string, IExchange> = {};

  for (const [exchange, { settings, legacy }] of readExchanges(
    stored,
    warnings,
  )) {
    if (legacy.length > 0) {
      warnings.push(
        `${exchange}: ${legacy.length} pair(s) still in tradingSettings, served from there ` +
          'until `npm run migrate:pairs` moves them.',
      );
    }
    tradingSettings[exchange] = { ...settings, pairs: [...legacy] };
  }

  for (const record of records) {
    entryFor(tradingSettings, record, warnings, { pairs: [] }).pairs.push(
      botPairOf(record),
    );
  }

  return { tradingSettings, warnings };
}

/**
 * `tradingSettings` tel que **le bot** le lit sur `/internal/users` : chaque
 * paire porte son `id` et sa `version` (`BotPair`, contrat 0.49.0), pour
 * qu'une décision du bot dise avec quelle version de quelle paire elle a été
 * prise.
 *
 * **Aucun repli** : une paire encore à l'ancien emplacement n'a ni l'un ni
 * l'autre. L'appelant refuse de servir un tel compte (`legacyPairCount`) ;
 * ici, en trouver un quand même est une erreur de programmation, qui lève
 * plutôt que de servir une paire sans identité.
 */
export function assembleBotTradingSettings(
  stored: unknown,
  records: readonly PairRecord[],
): AssembledTradingSettings<BotExchange> {
  const warnings: string[] = [];
  const tradingSettings: Record<string, BotExchange> = {};

  for (const [exchange, { settings, legacy }] of readExchanges(
    stored,
    warnings,
  )) {
    if (legacy.length > 0) {
      throw new Error(
        `${exchange}: ${legacy.length} pair(s) still in tradingSettings reached the bot view; ` +
          'the account should have been refused before.',
      );
    }
    tradingSettings[exchange] = { ...settings, pairs: [] };
  }

  for (const record of records) {
    entryFor(tradingSettings, record, warnings, { pairs: [] }).pairs.push(
      botPairOf(record),
    );
  }

  return { tradingSettings, warnings };
}

/** Les exchanges rangés sur le compte ; ce qui n'en a pas la forme est écarté, et dit. */
function readExchanges(
  stored: unknown,
  warnings: string[],
): Map<string, StoredExchange> {
  const exchanges = new Map<string, StoredExchange>();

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
    } else if (legacy !== undefined) {
      warnings.push(
        `tradingSettings.${exchange}.pairs is not a list: it is left out.`,
      );
    }

    exchanges.set(exchange, {
      settings: exchangeSettings,
      legacy: legacyPairs,
    });
  }

  return exchanges;
}

/** L'entrée de l'exchange d'une paire, créée sans `enabled` s'il a disparu du compte, et dit. */
function entryFor<E>(
  target: Record<string, E>,
  record: PairRecord,
  warnings: string[],
  empty: E,
): E {
  const entry = target[record.exchange];
  if (entry !== undefined) return entry;

  warnings.push(
    `${record.exchange}/${record.name}: the account has no such exchange; ` +
      'the pair is served under an entry without an enabled flag.',
  );
  target[record.exchange] = empty;
  return empty;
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
