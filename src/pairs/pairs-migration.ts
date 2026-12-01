import {
  checkExchangeKey,
  checkPairDocument,
  EXCHANGE_KEY_PATTERN,
  type PairDocument,
} from '@syldel/trading-shared-types';
import { isPlainObject } from './trading-settings-assembly';

/**
 * ============================================================================
 * 🚚 LA MIGRATION DES PAIRES — de `tradingSettings` vers la collection `pairs`
 *
 * Étape 5a. Explicite et jamais silencieuse : à blanc par défaut, elle dit
 * compte par compte ce qu'elle déplacerait ; `--apply` l'écrit.
 *
 * - **Tout ou rien par compte.** Une seule paire refusée laisse le compte tel
 *   quel, et le refus est nommé. Déplacer les autres en laissant celle-là à
 *   l'ancien emplacement ferait deux sources pour un même compte.
 * - **Rien n'est réécrit.** Une paire est rangée telle que l'app l'a écrite ;
 *   une paire que le contrôle refuse (une ancienne forme, un champ inconnu)
 *   n'est ni corrigée ni écartée : elle bloque son compte, et le rapport dit
 *   pourquoi.
 * - **Relançable.** Un compte migré n'a plus de clé `pairs` : il est rapporté
 *   comme n'ayant rien à déplacer.
 * ============================================================================
 */

export interface PairMove {
  exchange: string;
  pair: PairDocument;
  /** Caractères du JSON de la paire : ce qu'elle pesait dans la limite de 10 000 de `tradingSettings`. */
  size: number;
}

export interface PairsMigrationPlan {
  userId: string;
  username: string;
  /** Dans l'ordre de `tradingSettings` : il devient l'ordre de création. */
  moves: PairMove[];
  /** Les exchanges dont la clé `pairs` sera retirée, listes vides comprises. */
  emptiedExchanges: string[];
  /** Vide si le compte peut être migré ; sinon, il ne l'est pas du tout. */
  refusals: string[];
}

export interface MigrationAccount {
  userId: string;
  username: string;
  tradingSettings: unknown;
}

/**
 * Ce que la migration ferait d'un compte, sans rien écrire.
 *
 * `existingNames` : les paires déjà dans la collection pour ce compte, en
 * `exchange/nom`. Une paire de l'ancien emplacement qui en porte un est
 * refusée — elle ne devrait pas exister, les écritures étant refusées tant
 * que le compte n'est pas migré, mais ce n'est pas à la migration de choisir
 * laquelle garder.
 */
export function planPairsMigration(
  account: MigrationAccount,
  existingNames: ReadonlySet<string>,
): PairsMigrationPlan {
  const plan: PairsMigrationPlan = {
    userId: account.userId,
    username: account.username,
    moves: [],
    emptiedExchanges: [],
    refusals: [],
  };

  const settings = account.tradingSettings;
  if (settings === undefined || settings === null) return plan;
  if (!isPlainObject(settings)) {
    plan.refusals.push('tradingSettings is not an object.');
    return plan;
  }

  for (const [exchange, value] of Object.entries(settings)) {
    if (!isPlainObject(value) || !('pairs' in value)) continue;
    const { pairs } = value;
    if (!Array.isArray(pairs)) {
      plan.refusals.push(`${exchange}: pairs is not a list.`);
      continue;
    }
    // La clé devient le champ `exchange` des paires et un chemin écrit
    // (`tradingSettings.<exchange>.pairs`) : hors du motif du contrat, elle
    // ne pourrait ni être recréée par l'app, ni être retirée sans risque.
    if (checkExchangeKey(exchange).length > 0) {
      plan.refusals.push(
        `${exchange}: the exchange key does not match ${EXCHANGE_KEY_PATTERN}.`,
      );
      continue;
    }
    plan.emptiedExchanges.push(exchange);

    const seen = new Set<string>();
    pairs.forEach((pair: unknown, index) => {
      const label = `${exchange}/${
        isPlainObject(pair) && typeof pair.name === 'string'
          ? pair.name
          : `#${index + 1}`
      }`;

      const issues = checkPairDocument(pair);
      if (issues.length > 0) {
        plan.refusals.push(
          `${label}: ${issues.map((issue) => `${issue.code}${issue.field ? ` (${issue.field})` : ''}`).join(', ')}.`,
        );
        return;
      }

      const { name } = pair as PairDocument;
      const key = `${exchange}/${name}`;
      if (seen.has(key)) {
        plan.refusals.push(
          `${label}: two pairs share this name on ${exchange}.`,
        );
        return;
      }
      seen.add(key);
      if (existingNames.has(key)) {
        plan.refusals.push(`${label}: the collection already has this pair.`);
        return;
      }

      plan.moves.push({
        exchange,
        pair: pair as PairDocument,
        size: JSON.stringify(pair).length,
      });
    });
  }

  return plan;
}

/** Le rapport d'un compte, une ligne par paire, lisible dans un terminal. */
export function describePlan(plan: PairsMigrationPlan): string[] {
  const head = `${plan.username} (${plan.userId})`;
  if (plan.refusals.length > 0) {
    return [
      `${head}: NOT migrated, ${plan.refusals.length} refusal(s):`,
      ...plan.refusals.map((refusal) => `  - ${refusal}`),
    ];
  }
  if (plan.emptiedExchanges.length === 0) {
    return [`${head}: nothing to move.`];
  }
  return [
    `${head}: ${plan.moves.length} pair(s) to move` +
      (plan.moves.length === 0
        ? `, empty lists removed from ${plan.emptiedExchanges.join(', ')}.`
        : ':'),
    ...plan.moves.map(
      ({ exchange, pair, size }) =>
        `  - ${exchange}/${pair.name} ${pair.interval}, ratio ${pair.ratio}, ` +
        `${pair.enabled === true ? 'enabled' : 'disabled'}, ` +
        `strategy "${pair.strategy?.name ?? 'none'}", ${size} chars`,
    ),
  ];
}
