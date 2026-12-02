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

/**
 * `409 STALE_VERSION` d'une publication : le corps de la bibliothèque
 * (`StrategyLibraryConflict`, que l'app sait lire), avec un message propre à
 * ce que la requête demandait.
 *
 * Le message de `staleStrategyVersion` supposait un document modifié
 * ailleurs. Mesuré sur le service de développement le 2026-12-02 : publier une
 * version 2 que le compte n'a jamais eue répondait « The strategy changed
 * elsewhere: the account holds version 1 » — un faux diagnostic, alors que
 * c'est la requête qui nommait une version inconnue.
 */
export function stalePublishSource(
  requested: number,
  current: StrategyLibraryRecord | null,
): ConflictException {
  const body: StrategyLibraryConflict = {
    code: 'STALE_VERSION',
    message: stalePublishMessage(requested, current),
    current,
  };
  return new ConflictException(body);
}

/** Pure, testée : un message par cas, qui dit ce que le compte tient et ce qui n'est pas publié. */
export function stalePublishMessage(
  requested: number,
  current: StrategyLibraryRecord | null,
): string {
  if (current === null) {
    return 'Nothing published: your library on the account holds no strategy under this id.';
  }
  if (current.deletedAt !== null) {
    return `Nothing published: the strategy was deleted from your library (its trace is version ${current.version}).`;
  }
  if (current.version > requested) {
    return `Nothing published: the strategy changed since version ${requested}, the account holds version ${current.version}. Review it before publishing.`;
  }
  return `Nothing published: the account never held version ${requested} of this strategy, it holds version ${current.version}.`;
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
