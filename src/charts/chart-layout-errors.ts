import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  MAX_CHART_LAYOUTS,
  type ChartLayoutConflict,
  type ChartLayoutIssue,
  type ChartLayoutRecord,
  type ChartLayoutRejection,
  type ChartLayoutsFull,
} from '@syldel/trading-shared-types';

/**
 * Les refus des routes des charts, chacun avec le corps du contrat
 * (`ChartLayoutErrorBody`). L'app lit `code`, jamais le texte.
 */

export function invalidChartLayout(
  issues: ChartLayoutIssue[],
): BadRequestException {
  const body: ChartLayoutRejection = {
    code: 'INVALID_CHART_LAYOUT',
    message: issues.map((issue) => issue.message).join(' '),
    issues,
  };
  return new BadRequestException(body);
}

export function staleChartLayoutVersion(
  current: ChartLayoutRecord | null,
): ConflictException {
  const body: ChartLayoutConflict = {
    code: 'STALE_VERSION',
    message: staleChartLayoutMessage(current),
    current,
  };
  return new ConflictException(body);
}

/** Pure, testée : ce que le compte tient pour cette paire, dit sans supposer d'où vient l'écart. */
export function staleChartLayoutMessage(
  current: ChartLayoutRecord | null,
): string {
  if (current === null) {
    return 'The account holds no chart for this pair: it was never stored, or its removal trace was purged.';
  }
  if (current.deletedAt !== null) {
    return `The ${current.coin} chart was removed from the watchlist elsewhere: the account holds its trace, version ${current.version}.`;
  }
  return `The ${current.coin} chart changed elsewhere: the account holds version ${current.version}.`;
}

export function chartLayoutsFull(): ConflictException {
  const body: ChartLayoutsFull = {
    code: 'CHART_LAYOUTS_FULL',
    message: `The account already holds ${MAX_CHART_LAYOUTS} charts, removal traces included: the limit.`,
    limit: MAX_CHART_LAYOUTS,
  };
  return new ConflictException(body);
}
