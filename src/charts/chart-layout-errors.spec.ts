import type { ChartLayoutRecord } from '@syldel/trading-shared-types';
import {
  chartLayoutsFull,
  invalidChartLayout,
  staleChartLayoutMessage,
  staleChartLayoutVersion,
} from './chart-layout-errors';

const RECORD: ChartLayoutRecord = {
  coin: 'xyz:BRENTOIL',
  interval: '4h',
  addedAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 1,
  layout: {},
  version: 3,
  storedAt: '2026-12-15T10:00:00.000Z',
  deletedAt: null,
};

/**
 * Les refus des routes des charts : le code que l'app lit, et un message qui
 * dit ce que le compte tient sans supposer d'où vient l'écart.
 */
describe('staleChartLayoutMessage', () => {
  it('says the account holds nothing for the pair', () => {
    expect(staleChartLayoutMessage(null)).toBe(
      'The account holds no chart for this pair: it was never stored, or its removal trace was purged.',
    );
  });

  it('names the pair and the version of a removal trace', () => {
    expect(
      staleChartLayoutMessage({
        ...RECORD,
        deletedAt: '2026-12-15T11:00:00.000Z',
      }),
    ).toBe(
      'The xyz:BRENTOIL chart was removed from the watchlist elsewhere: the account holds its trace, version 3.',
    );
  });

  it('names the pair and the version of a chart changed elsewhere', () => {
    expect(staleChartLayoutMessage(RECORD)).toBe(
      'The xyz:BRENTOIL chart changed elsewhere: the account holds version 3.',
    );
  });
});

describe('the bodies of the refusals', () => {
  it('answers a stale version with 409 and what the account holds', () => {
    const error = staleChartLayoutVersion(RECORD);

    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'STALE_VERSION',
      current: RECORD,
    });
  });

  it('answers a full account with 409 and the limit', () => {
    const error = chartLayoutsFull();

    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'CHART_LAYOUTS_FULL',
      limit: 200,
    });
  });

  it('answers an invalid chart with 400, joining the messages', () => {
    const error = invalidChartLayout([
      { code: 'INVALID_COIN', field: 'coin', message: 'Bad pair.' },
      {
        code: 'INVALID_INTERVAL',
        field: 'document.interval',
        message: 'Bad interval.',
      },
    ]);

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'INVALID_CHART_LAYOUT',
      message: 'Bad pair. Bad interval.',
    });
  });
});
