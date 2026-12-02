import type { StrategyLibraryDocument } from '@syldel/trading-shared-types';
import type { Strategy } from './strategy.schema';
import {
  storedFieldsOf,
  toStrategyRecord,
  versionParamOf,
} from './strategy-record';

/**
 * Le passage entre le document rangé et le contrat : l'app doit relire ce
 * qu'elle a envoyé, ni plus ni moins.
 */
const STORED: Strategy = {
  strategyId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  ownerId: '6988f407ce0abe569e99edab',
  name: 'Basic HMA 9X21',
  block: { exitBehavior: 'STRATEGY_SIGNAL', long: { latent: [] } },
  createdAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 2,
  version: 3,
  storedAt: new Date('2026-12-01T10:00:00.000Z'),
  deletedAt: null,
};

describe('toStrategyRecord', () => {
  it('renders the stored document under the contract names, the owner left out', () => {
    expect(toStrategyRecord(STORED)).toEqual({
      id: STORED.strategyId,
      name: 'Basic HMA 9X21',
      block: STORED.block,
      createdAt: 1_795_000_000_000,
      updatedAt: 1_795_000_100_000,
      schemaVersion: 2,
      version: 3,
      storedAt: '2026-12-01T10:00:00.000Z',
      deletedAt: null,
    });
  });

  // Un champ absent à l'écriture reste absent : l'app relirait sinon `description: undefined`.
  it('leaves out a description that was never written', () => {
    expect(toStrategyRecord(STORED)).not.toHaveProperty('description');
    expect(
      toStrategyRecord({ ...STORED, description: 'Trend' }).description,
    ).toBe('Trend');
  });

  it('dates a deletion trace in ISO 8601', () => {
    expect(
      toStrategyRecord({
        ...STORED,
        deletedAt: new Date('2026-12-02T08:30:00.000Z'),
      }).deletedAt,
    ).toBe('2026-12-02T08:30:00.000Z');
  });
});

describe('storedFieldsOf', () => {
  const DOCUMENT: StrategyLibraryDocument = {
    id: STORED.strategyId,
    name: STORED.name,
    block: STORED.block as StrategyLibraryDocument['block'],
    createdAt: STORED.createdAt,
    updatedAt: STORED.updatedAt,
    schemaVersion: 2,
  };

  // L'`id` vient du chemin, contrôlé égal au document par le contrat.
  it('stores the fields of the document without its id', () => {
    expect(storedFieldsOf(DOCUMENT)).toEqual({
      name: STORED.name,
      block: STORED.block,
      createdAt: STORED.createdAt,
      updatedAt: STORED.updatedAt,
      schemaVersion: 2,
    });
  });

  it('keeps a description when there is one', () => {
    expect(
      storedFieldsOf({ ...DOCUMENT, description: 'Trend' }).description,
    ).toBe('Trend');
  });
});

describe('the origin of a copy imported from the marketplace', () => {
  const FORKED_FROM = {
    publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
    version: 2,
    name: 'Basic HMA 9X21',
    author: 'rabby_01',
  };

  it('stores it and renders it back', () => {
    const DOCUMENT: StrategyLibraryDocument = {
      id: STORED.strategyId,
      name: STORED.name,
      block: STORED.block as StrategyLibraryDocument['block'],
      createdAt: STORED.createdAt,
      updatedAt: STORED.updatedAt,
      schemaVersion: 2,
      forkedFrom: FORKED_FROM,
    };

    expect(storedFieldsOf(DOCUMENT).forkedFrom).toEqual(FORKED_FROM);
    expect(
      toStrategyRecord({ ...STORED, forkedFrom: FORKED_FROM }).forkedFrom,
    ).toEqual(FORKED_FROM);
  });

  it('leaves it out of a document written here', () => {
    expect(toStrategyRecord(STORED)).not.toHaveProperty('forkedFrom');
  });

  // Champ par champ : un sous-document Mongoose porte ses propriétés internes,
  // et un champ ajouté au schéma ne doit pas sortir sans passer par le contrat.
  it('renders only the fields of the contract', () => {
    const stored = {
      ...STORED,
      forkedFrom: { ...FORKED_FROM, _id: 'x', extra: true },
    } as unknown as Strategy;

    expect(toStrategyRecord(stored).forkedFrom).toEqual(FORKED_FROM);
  });
});

describe('versionParamOf', () => {
  it('reads a query parameter made of digits only', () => {
    expect(versionParamOf('12')).toBe(12);
  });

  // Lus, ces textes deviendraient une version : rendus tels quels, le contrat les refuse.
  it.each(['3abc', '3.0', '-1', ' 3', ''])(
    'leaves %j for the contract to refuse',
    (raw) => {
      expect(versionParamOf(raw)).toBe(raw);
    },
  );
});
