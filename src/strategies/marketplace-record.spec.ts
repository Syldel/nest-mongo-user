import { toPublishedStrategy } from './marketplace-record';
import type { PublishedStrategyVersion } from './published-strategy.schema';

/** Ce qu'une version publiée montre, et à qui. */
const STORED: PublishedStrategyVersion = {
  publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
  version: 2,
  authorId: '6988f407ce0abe569e99edab',
  author: 'rabby_01',
  sourceStrategyId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  sourceVersion: 7,
  name: 'Basic HMA 9X21',
  description: 'Long when the HMA 9 crosses above the HMA 21.',
  block: { exitBehavior: 'STRATEGY_SIGNAL' },
  schemaVersion: 2,
  publishedAt: new Date('2026-12-02T09:00:00.000Z'),
  unpublishedAt: null,
};

describe('toPublishedStrategy', () => {
  it('renders a published version to another account, without its source', () => {
    expect(toPublishedStrategy(STORED, 'another-account')).toEqual({
      publishedId: STORED.publishedId,
      version: 2,
      name: 'Basic HMA 9X21',
      description: STORED.description,
      block: STORED.block,
      schemaVersion: 2,
      author: 'rabby_01',
      publishedAt: '2026-12-02T09:00:00.000Z',
      unpublishedAt: null,
    });
  });

  // L'identifiant d'un document privé ne regarde que son propriétaire.
  it('names the library document and its version to the author only', () => {
    expect(toPublishedStrategy(STORED, STORED.authorId).source).toEqual({
      strategyId: STORED.sourceStrategyId,
      version: 7,
    });
  });

  it('never renders the id of the author account', () => {
    expect(
      JSON.stringify(toPublishedStrategy(STORED, STORED.authorId)),
    ).not.toContain(STORED.authorId);
  });

  it('dates an unpublished version in ISO 8601', () => {
    expect(
      toPublishedStrategy(
        { ...STORED, unpublishedAt: new Date('2026-12-03T10:00:00.000Z') },
        'x',
      ).unpublishedAt,
    ).toBe('2026-12-03T10:00:00.000Z');
  });
});
