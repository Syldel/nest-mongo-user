import type { ChartLayoutDocument } from '@syldel/trading-shared-types';
import type { ChartLayout } from './chart-layout.schema';
import { storedFieldsOf, toChartLayoutRecord } from './chart-layout-record';

/** Le passage entre le chart rangé et le contrat : l'app doit relire ce qu'elle a envoyé. */
const DOCUMENT: ChartLayoutDocument = {
  coin: 'HYPE/USDC',
  interval: '1d',
  addedAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 1,
  layout: { activeIndicators: [], strategyRefs: [], expressionRefs: [] },
};

describe('toChartLayoutRecord', () => {
  it('returns the document as written, with the version and dates the account wrote', () => {
    const stored: ChartLayout = {
      ...DOCUMENT,
      ownerId: 'u1',
      version: 2,
      storedAt: new Date('2026-12-15T10:00:00.000Z'),
      deletedAt: new Date('2026-12-15T11:00:00.000Z'),
    };

    expect(toChartLayoutRecord(stored)).toEqual({
      ...DOCUMENT,
      version: 2,
      storedAt: '2026-12-15T10:00:00.000Z',
      deletedAt: '2026-12-15T11:00:00.000Z',
    });
  });

  it('gives a live chart a null deletedAt, never an absent one', () => {
    const stored: ChartLayout = {
      ...DOCUMENT,
      ownerId: 'u1',
      version: 1,
      storedAt: new Date('2026-12-15T10:00:00.000Z'),
      deletedAt: null,
    };

    expect(toChartLayoutRecord(stored).deletedAt).toBeNull();
  });
});

describe('storedFieldsOf', () => {
  // La paire est celle de l'adresse, contrôlée égale au document : elle n'est pas un champ réécrit.
  it('stores every field of the chart but its pair', () => {
    expect(storedFieldsOf(DOCUMENT)).toEqual({
      interval: '1d',
      addedAt: 1_795_000_000_000,
      updatedAt: 1_795_000_100_000,
      schemaVersion: 1,
      layout: DOCUMENT.layout,
    });
  });
});
