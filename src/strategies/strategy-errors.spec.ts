import { ConflictException } from '@nestjs/common';
import type { StrategyLibraryRecord } from '@syldel/trading-shared-types';
import { stalePublishMessage, stalePublishSource } from './strategy-errors';

/**
 * Le refus d'une publication dont la version n'est pas celle du compte. Le
 * message dit ce qui s'est passé selon le cas, jamais un « changé ailleurs »
 * supposé : publier une version jamais rangée le disait (mesuré le 2026-12-02).
 */
const RECORD: StrategyLibraryRecord = {
  id: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  name: 'Basic HMA 9X21',
  block: { exitBehavior: 'STRATEGY_SIGNAL' },
  createdAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 2,
  version: 3,
  storedAt: '2026-12-02T10:00:00.000Z',
  deletedAt: null,
};

describe('stalePublishMessage', () => {
  it('says the account holds no such document', () => {
    expect(stalePublishMessage(1, null)).toBe(
      'Nothing published: your library on the account holds no strategy under this id.',
    );
  });

  it('says the document was deleted, naming its trace', () => {
    expect(
      stalePublishMessage(3, {
        ...RECORD,
        version: 4,
        deletedAt: '2026-12-02T11:00:00.000Z',
      }),
    ).toBe(
      'Nothing published: the strategy was deleted from your library (its trace is version 4).',
    );
  });

  it('says the document changed since the version the app read', () => {
    expect(stalePublishMessage(2, RECORD)).toBe(
      'Nothing published: the strategy changed since version 2, the account holds version 3. Review it before publishing.',
    );
  });

  // Une version que le compte n'a jamais eue : rien n'a changé ailleurs.
  it('says the account never held a version ahead of its own', () => {
    expect(stalePublishMessage(5, RECORD)).toBe(
      'Nothing published: the account never held version 5 of this strategy, it holds version 3.',
    );
  });
});

describe('stalePublishSource', () => {
  it('answers 409 with the library conflict body the app reads', () => {
    const error = stalePublishSource(2, RECORD);

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toEqual({
      code: 'STALE_VERSION',
      message: stalePublishMessage(2, RECORD),
      current: RECORD,
    });
  });
});
