import { ConflictException } from '@nestjs/common';
import type {
  PublishedStrategy,
  StrategyLibraryRecord,
} from '@syldel/trading-shared-types';
import {
  staleImportMessage,
  stalePublishedVersion,
  stalePublishedVersionMessage,
  stalePublishMessage,
  stalePublishSource,
} from './strategy-errors';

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

/**
 * Le refus d'un import dont l'`id` est déjà pris (contrat 0.47.0) : le message
 * dit ce que le compte range sous cet `id`, sans parler d'un document modifié
 * ailleurs.
 */
describe('staleImportMessage', () => {
  const ORIGIN = {
    publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
    version: 2,
    name: 'Basic HMA 9X21',
    author: 'rabby_01',
  };

  it('says another request took the id at the same moment', () => {
    expect(staleImportMessage(null)).toBe(
      'Nothing imported: another request took this id at the same moment. Send the import again.',
    );
  });

  it('says the id is held by a deletion trace, naming its version', () => {
    expect(
      staleImportMessage({
        ...RECORD,
        forkedFrom: ORIGIN,
        deletedAt: '2026-12-02T11:00:00.000Z',
      }),
    ).toBe(
      'Nothing imported: your library holds the deletion trace of a strategy under this id (version 3). Import under a new id.',
    );
  });

  it('names the published version a copy already held under the id comes from', () => {
    expect(staleImportMessage({ ...RECORD, forkedFrom: ORIGIN })).toBe(
      'Nothing imported: your library already holds, under this id, a copy of pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c version 2.',
    );
  });

  it('names the strategy of the library held under the id', () => {
    expect(staleImportMessage(RECORD)).toBe(
      'Nothing imported: your library already holds another strategy under this id, "Basic HMA 9X21".',
    );
  });
});

describe('stalePublishedVersion', () => {
  const LATEST: PublishedStrategy = {
    publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
    version: 3,
    name: 'Basic HMA 9X21',
    description: 'Long when the HMA 9 crosses above the HMA 21.',
    block: { exitBehavior: 'STRATEGY_SIGNAL' },
    schemaVersion: 2,
    author: 'rabby_01',
    publishedAt: '2026-12-03T10:00:00.000Z',
    unpublishedAt: null,
  };

  it('says the listing moved on since the version the app showed', () => {
    expect(stalePublishedVersionMessage(2, LATEST)).toBe(
      'Nothing imported: pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c moved on to version 3 since version 2. Review it before importing.',
    );
  });

  // Une version que la fiche n'a jamais eue : rien n'a bougé.
  it('says the listing never had a version ahead of its latest', () => {
    expect(stalePublishedVersionMessage(4, LATEST)).toBe(
      'Nothing imported: pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c has no version 4, its latest is version 3.',
    );
  });

  it('answers 409 with the listing the marketplace shows now', () => {
    const error = stalePublishedVersion(2, LATEST);

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toEqual({
      code: 'STALE_PUBLISHED_VERSION',
      message: stalePublishedVersionMessage(2, LATEST),
      current: LATEST,
    });
  });
});
