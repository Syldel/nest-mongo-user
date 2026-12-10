import type { PairRecord } from '@syldel/trading-shared-types';
import {
  assembleBotTradingSettings,
  assembleTradingSettings,
  legacyPairCount,
  toPairRecord,
} from './trading-settings-assembly';
import type { Pair } from './pair.schema';

/**
 * Ce que le bot et les écrans de l'app lisent dans `tradingSettings` n'a pas
 * bougé quand les paires ont changé d'emplacement (étape 5a). Depuis le
 * 2026-12-10, chaque paire de la collection y porte en plus son `id` et sa
 * `version` (`BotPair`, contrat 0.49.0).
 */
const record = (overrides: Partial<PairRecord> = {}): PairRecord => ({
  id: 'pr_0123456789abcdef01234567',
  exchange: 'hyperliquid',
  name: 'BTC',
  ratio: 5,
  enabled: true,
  interval: '240',
  strategy: {
    name: 'Basic HMA 9X21',
    shortname: 'advanced-rules',
    exitBehavior: 'STRATEGY_SIGNAL',
  },
  version: 4,
  createdAt: '2026-12-01T10:00:00.000Z',
  storedAt: '2026-12-01T11:00:00.000Z',
  ...overrides,
});

describe('assembleTradingSettings', () => {
  it('serves the pairs of the collection in the shape the bot has always read, with their id and version', () => {
    const { tradingSettings, warnings } = assembleTradingSettings(
      { hyperliquid: { enabled: true } },
      [record(), record({ name: 'xyz:BRENTOIL', enabled: false })],
    );

    expect(tradingSettings).toEqual({
      hyperliquid: {
        enabled: true,
        pairs: [
          {
            name: 'BTC',
            ratio: 5,
            enabled: true,
            interval: '240',
            strategy: record().strategy,
            id: 'pr_0123456789abcdef01234567',
            version: 4,
          },
          {
            name: 'xyz:BRENTOIL',
            ratio: 5,
            enabled: false,
            interval: '240',
            strategy: record().strategy,
            id: 'pr_0123456789abcdef01234567',
            version: 4,
          },
        ],
      },
    });
    expect(warnings).toEqual([]);
  });

  it('gives neither the exchange nor the dates, which the account alone writes', () => {
    const { tradingSettings } = assembleTradingSettings(
      { hyperliquid: { enabled: true } },
      [record()],
    );
    const pair = tradingSettings.hyperliquid.pairs[0];
    for (const field of ['exchange', 'createdAt', 'storedAt']) {
      expect(pair).not.toHaveProperty(field);
    }
  });

  // La provenance sert l'app ; le bot exécute la copie et ne doit pas
  // recevoir de quoi la confondre avec le document de la bibliothèque.
  it('never gives the bot the provenance of a pair', () => {
    const { tradingSettings } = assembleTradingSettings(
      { hyperliquid: { enabled: true } },
      [
        record({
          provenance: {
            strategyId: 'st_3f6c2a9e',
            version: 4,
            name: 'Basic HMA 9X21',
          },
        }),
      ],
    );
    expect(tradingSettings.hyperliquid.pairs[0]).not.toHaveProperty(
      'provenance',
    );
  });

  it('keeps the order it receives, which is the order of creation', () => {
    const { tradingSettings } = assembleTradingSettings({ hyperliquid: {} }, [
      record({ name: 'ETH' }),
      record({ name: 'BTC' }),
    ]);
    expect(tradingSettings.hyperliquid.pairs.map((pair) => pair.name)).toEqual([
      'ETH',
      'BTC',
    ]);
  });

  it('gives an exchange without pairs an empty list, as IExchange requires', () => {
    expect(
      assembleTradingSettings({ hyperliquid: { enabled: false } }, [])
        .tradingSettings,
    ).toEqual({ hyperliquid: { enabled: false, pairs: [] } });
  });

  // Le repli de la bascule : entre le déploiement et la migration, le bot ne
  // doit pas voir « zéro paire ».
  it('serves the pairs still kept in tradingSettings, and says so', () => {
    const legacy = { name: 'ETH', ratio: 3, interval: '15', enabled: true };
    const { tradingSettings, warnings } = assembleTradingSettings(
      { hyperliquid: { enabled: true, pairs: [legacy] } },
      [],
    );

    expect(tradingSettings.hyperliquid.pairs).toEqual([legacy]);
    expect(warnings).toEqual([
      expect.stringContaining('1 pair(s) still in tradingSettings'),
    ]);
  });

  it('serves a pair whose exchange is gone from the account, and says so instead of hiding it', () => {
    const { tradingSettings, warnings } = assembleTradingSettings({}, [
      record(),
    ]);

    expect(tradingSettings.hyperliquid.pairs).toHaveLength(1);
    expect(tradingSettings.hyperliquid).not.toHaveProperty('enabled');
    expect(warnings).toEqual([
      expect.stringContaining('the account has no such exchange'),
    ]);
  });

  it('serves an account without tradingSettings as empty, without a warning', () => {
    expect(assembleTradingSettings(undefined, [])).toEqual({
      tradingSettings: {},
      warnings: [],
    });
  });

  it.each([
    ['a list', []],
    ['a text', 'x'],
  ])('names tradingSettings stored as %s', (_label, stored) => {
    expect(assembleTradingSettings(stored, []).warnings).toEqual([
      expect.stringContaining('tradingSettings is not an object'),
    ]);
  });

  it('names an exchange stored as something else than an object, and leaves it out', () => {
    const { tradingSettings, warnings } = assembleTradingSettings(
      { hyperliquid: true },
      [],
    );
    expect(tradingSettings).toEqual({});
    expect(warnings).toEqual([
      expect.stringContaining('tradingSettings.hyperliquid is not an object'),
    ]);
  });

  it('names a pairs field that is not a list, and leaves it out', () => {
    const { tradingSettings, warnings } = assembleTradingSettings(
      { hyperliquid: { enabled: true, pairs: { BTC: {} } } },
      [],
    );
    expect(tradingSettings.hyperliquid).toEqual({ enabled: true, pairs: [] });
    expect(warnings).toEqual([expect.stringContaining('is not a list')]);
  });
});

describe('assembleBotTradingSettings', () => {
  it('serves each pair with the id and version a decision of the bot will name', () => {
    const { tradingSettings, warnings } = assembleBotTradingSettings(
      { hyperliquid: { enabled: true } },
      [record({ version: 9 })],
    );

    expect(tradingSettings).toEqual({
      hyperliquid: {
        enabled: true,
        pairs: [
          {
            name: 'BTC',
            ratio: 5,
            enabled: true,
            interval: '240',
            strategy: record().strategy,
            id: 'pr_0123456789abcdef01234567',
            version: 9,
          },
        ],
      },
    });
    expect(warnings).toEqual([]);
  });

  // Une paire à l'ancien emplacement n'a pas d'identité : la servir au bot
  // ferait mentir le type. L'appelant refuse le compte avant ; arriver ici
  // quand même est une erreur de programmation, pas un cas à servir.
  it('never serves a pair still kept in tradingSettings, which has no id', () => {
    const legacy = { name: 'ETH', ratio: 3, interval: '15', enabled: true };

    expect(() =>
      assembleBotTradingSettings(
        { hyperliquid: { enabled: true, pairs: [legacy] } },
        [],
      ),
    ).toThrow('1 pair(s) still in tradingSettings reached the bot view');
  });

  it('serves an exchange whose legacy list is empty, as a migrated account leaves it', () => {
    expect(
      assembleBotTradingSettings(
        { hyperliquid: { enabled: true, pairs: [] } },
        [],
      ).tradingSettings,
    ).toEqual({ hyperliquid: { enabled: true, pairs: [] } });
  });

  it('serves a pair whose exchange is gone from the account, and says so', () => {
    const { tradingSettings, warnings } = assembleBotTradingSettings({}, [
      record(),
    ]);

    expect(tradingSettings.hyperliquid.pairs).toEqual([
      expect.objectContaining({ id: 'pr_0123456789abcdef01234567' }),
    ]);
    expect(warnings).toEqual([
      expect.stringContaining('the account has no such exchange'),
    ]);
  });
});

describe('legacyPairCount', () => {
  it('counts the pairs still kept in tradingSettings, every exchange included', () => {
    expect(
      legacyPairCount({
        hyperliquid: { enabled: true, pairs: [{}, {}] },
        other: { pairs: [{}] },
      }),
    ).toBe(3);
  });

  // Une liste vide ne porte aucune paire qui pourrait doubler une paire de
  // la collection : elle ne bloque pas les écritures.
  it.each([
    [{ hyperliquid: { enabled: true } }],
    [{ hyperliquid: { pairs: [] } }],
    [undefined],
    ['x'],
  ])('finds none in %p', (stored) => {
    expect(legacyPairCount(stored)).toBe(0);
  });
});

describe('toPairRecord', () => {
  const stored: Pair = {
    pairId: 'pr_0123456789abcdef01234567',
    ownerId: '507f1f77bcf86cd799439011',
    exchange: 'hyperliquid',
    name: 'BTC',
    ratio: 5,
    interval: '240',
    version: 2,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    storedAt: new Date('2026-12-01T11:00:00Z'),
  };

  it('names the id as the contract does, and never exposes the owner', () => {
    const result = toPairRecord(stored);
    expect(result.id).toBe(stored.pairId);
    expect(result).not.toHaveProperty('pairId');
    expect(result).not.toHaveProperty('ownerId');
  });

  it('gives dates in ISO 8601, in UTC', () => {
    expect(toPairRecord(stored)).toMatchObject({
      createdAt: '2026-12-01T10:00:00.000Z',
      storedAt: '2026-12-01T11:00:00.000Z',
    });
  });

  it('leaves absent optional fields absent, and keeps a disabled flag', () => {
    expect(toPairRecord(stored)).not.toHaveProperty('enabled');
    expect(toPairRecord(stored)).not.toHaveProperty('strategy');
    expect(toPairRecord(stored)).not.toHaveProperty('provenance');
    expect(toPairRecord({ ...stored, enabled: false }).enabled).toBe(false);
  });

  it('returns the provenance as stored, its three fields and nothing else', () => {
    const provenance = {
      strategyId: 'st_3f6c2a9e',
      version: 4,
      name: 'Basic HMA 9X21',
    };
    const read = { ...provenance, _id: 'leaked' } as typeof provenance;
    expect(toPairRecord({ ...stored, provenance: read }).provenance).toEqual(
      provenance,
    );
  });
});
