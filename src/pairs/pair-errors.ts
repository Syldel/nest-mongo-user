import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  MAX_PAIR_HISTORY_DECISIONS,
  MAX_PAIRS_PER_ACCOUNT,
  type PairConflict,
  type PairHistoryIssue,
  type PairHistoryRejection,
  type PairIssue,
  type PairNameTaken,
  type PairRecord,
  type PairRejection,
  type PairsFull,
  type PairsNotMigrated,
  type UnknownExchange,
} from '@syldel/trading-shared-types';

/**
 * Les refus des routes de paires, chacun avec le corps du contrat
 * (`PairsErrorBody`). Une exception Nest construite sur un objet le renvoie
 * tel quel : l'app lit `code`, jamais le texte.
 */

export function invalidPair(issues: PairIssue[]): BadRequestException {
  const body: PairRejection = {
    code: 'INVALID_PAIR',
    message: issues.map((issue) => issue.message).join(' '),
    issues,
  };
  return new BadRequestException(body);
}

export function staleVersion(current: PairRecord | null): ConflictException {
  const body: PairConflict = {
    code: 'STALE_VERSION',
    message:
      current === null
        ? 'The pair no longer exists on the account: it was deleted elsewhere.'
        : `The pair changed elsewhere: the account holds version ${current.version}.`,
    current,
  };
  return new ConflictException(body);
}

export function pairNameTaken(current: PairRecord): ConflictException {
  const body: PairNameTaken = {
    code: 'PAIR_NAME_TAKEN',
    message: `${current.exchange} already has a pair named ${current.name}.`,
    current,
  };
  return new ConflictException(body);
}

export function invalidPairHistoryQuery(
  issues: PairHistoryIssue[],
): BadRequestException {
  const body: PairHistoryRejection = {
    code: 'INVALID_PAIR_HISTORY_QUERY',
    message: issues.map((issue) => issue.message).join(' '),
    issues,
  };
  return new BadRequestException(body);
}

/** Refusée plutôt que tronquée : une réponse coupée se lirait « le bot n'a rien fait ensuite ». */
export function tooManyDecisions(): BadRequestException {
  const body: PairHistoryRejection = {
    code: 'TOO_MANY_DECISIONS',
    message:
      `The window holds more than ${MAX_PAIR_HISTORY_DECISIONS} decisions: ` +
      'read a shorter one.',
  };
  return new BadRequestException(body);
}

/** Ni courante ni archivée : jamais trois listes vides, qui se liraient « le bot n'a rien fait ». */
export function pairNotFound(pairId: string): NotFoundException {
  const body: PairHistoryRejection = {
    code: 'PAIR_NOT_FOUND',
    message: `The account has no pair ${pairId}, current or archived.`,
  };
  return new NotFoundException(body);
}

export function unknownExchange(exchange: string): NotFoundException {
  const body: UnknownExchange = {
    code: 'UNKNOWN_EXCHANGE',
    message: `The account has no exchange "${exchange}".`,
    exchange,
  };
  return new NotFoundException(body);
}

export function pairsFull(): ConflictException {
  const body: PairsFull = {
    code: 'PAIRS_FULL',
    message: `The account already holds ${MAX_PAIRS_PER_ACCOUNT} pairs, the limit.`,
    limit: MAX_PAIRS_PER_ACCOUNT,
  };
  return new ConflictException(body);
}

/**
 * Le refus de `/internal/users` quand un compte garde des paires à l'ancien
 * emplacement : elles n'ont ni `id` ni `version`, que le bot reçoit depuis le
 * 2026-12-10. Le message nomme chaque compte, et dit ce que fait le bot d'ici
 * là — c'est lui qui l'écrit dans ses alertes.
 */
export function pairsNotMigratedForBot(
  accounts: readonly { username: string; count: number }[],
): ConflictException {
  const named = accounts
    .map(({ username, count }) => `${username} (${count})`)
    .join(', ');
  const body: PairsNotMigrated = {
    code: 'PAIRS_NOT_MIGRATED',
    message:
      `Account(s) still keeping pairs in tradingSettings, without id or version: ${named}. ` +
      'Run `npm run migrate:pairs`; until then the bot keeps the last list it read.',
  };
  return new ConflictException(body);
}

export function pairsNotMigrated(count: number): ConflictException {
  const body: PairsNotMigrated = {
    code: 'PAIRS_NOT_MIGRATED',
    message:
      `The account still keeps ${count} pair(s) in tradingSettings: ` +
      'they must be moved by `npm run migrate:pairs` before any pair is written.',
  };
  return new ConflictException(body);
}
