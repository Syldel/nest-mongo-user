import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  MAX_STRATEGY_LIBRARY_DOCUMENTS,
  type MarketplacePublishConflict,
  type MarketplaceRejection,
  type UnknownPublishedStrategy,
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

/** `400` : le corps de `POST /marketplace` ne passe pas `checkMarketplacePublish`. */
export function invalidPublishRequest(
  issues: StrategyLibraryIssue[],
): BadRequestException {
  const body: MarketplaceRejection = {
    code: 'INVALID_PUBLISH_REQUEST',
    message: issues.map((issue) => issue.message).join(' '),
    issues,
  };
  return new BadRequestException(body);
}

/** `409` : une autre publication du même document est passée au même instant. */
export function publishConflict(): ConflictException {
  const body: MarketplacePublishConflict = {
    code: 'PUBLISH_CONFLICT',
    message:
      'Another publication of this strategy went through at the same moment: nothing was published by this request. Send it again.',
  };
  return new ConflictException(body);
}

export function unknownPublishedStrategy(
  publishedId: string,
): NotFoundException {
  const body: UnknownPublishedStrategy = {
    code: 'UNKNOWN_PUBLISHED_STRATEGY',
    message: `The marketplace has no strategy published under "${publishedId}".`,
    publishedId,
  };
  return new NotFoundException(body);
}
