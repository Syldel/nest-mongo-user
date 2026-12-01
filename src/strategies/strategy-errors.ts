import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  MAX_STRATEGY_LIBRARY_DOCUMENTS,
  type StrategyLibraryConflict,
  type StrategyLibraryFull,
  type StrategyLibraryIssue,
  type StrategyLibraryRecord,
  type StrategyLibraryRejection,
} from '@syldel/trading-shared-types';

/**
 * Les refus des routes de la bibliothèque, chacun avec le corps du contrat
 * (`StrategyLibraryErrorBody`). L'app lit `code`, jamais le texte.
 */

export function invalidStrategyDocument(
  issues: StrategyLibraryIssue[],
): BadRequestException {
  const body: StrategyLibraryRejection = {
    code: 'INVALID_STRATEGY_DOCUMENT',
    message: issues.map((issue) => issue.message).join(' '),
    issues,
  };
  return new BadRequestException(body);
}

export function staleStrategyVersion(
  current: StrategyLibraryRecord | null,
): ConflictException {
  const body: StrategyLibraryConflict = {
    code: 'STALE_VERSION',
    message:
      current === null
        ? 'The account holds no strategy under this id: it was never stored, or its deletion trace was purged.'
        : current.deletedAt !== null
          ? `The strategy was deleted elsewhere: the account holds its trace, version ${current.version}.`
          : `The strategy changed elsewhere: the account holds version ${current.version}.`,
    current,
  };
  return new ConflictException(body);
}

export function strategyLibraryFull(): ConflictException {
  const body: StrategyLibraryFull = {
    code: 'STRATEGY_LIBRARY_FULL',
    message: `The library already holds ${MAX_STRATEGY_LIBRARY_DOCUMENTS} documents, deletion traces included: the limit.`,
    limit: MAX_STRATEGY_LIBRARY_DOCUMENTS,
  };
  return new ConflictException(body);
}
