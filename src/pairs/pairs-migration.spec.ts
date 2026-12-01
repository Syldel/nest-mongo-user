import {
  describePlan,
  planPairsMigration,
  type MigrationAccount,
} from './pairs-migration';

/**
 * La migration déplace des paires qui pilotent de l'argent réel : elle ne
 * corrige rien, n'écarte rien, et refuse un compte entier plutôt que d'en
 * déplacer une partie.
 */
const BTC = { name: 'BTC', ratio: 5, enabled: true, interval: '240' };
const ETH = {
  name: 'ETH',
  ratio: 3,
  interval: '15',
  strategy: { name: 'Basic HMA 9X21', shortname: 'advanced-rules' },
};

const account = (tradingSettings: unknown): MigrationAccount => ({
  userId: '507f1f77bcf86cd799439011',
  username: 'alice',
  tradingSettings,
});

describe('planPairsMigration', () => {
  it('moves every pair as written, in the order of tradingSettings', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { enabled: true, pairs: [ETH, BTC] } }),
      new Set(),
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.moves).toEqual([
      { exchange: 'hyperliquid', pair: ETH, size: JSON.stringify(ETH).length },
      { exchange: 'hyperliquid', pair: BTC, size: JSON.stringify(BTC).length },
    ]);
    expect(plan.emptiedExchanges).toEqual(['hyperliquid']);
  });

  it('removes an empty pairs list too, so a migrated account has no pairs key left', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { enabled: true, pairs: [] } }),
      new Set(),
    );
    expect(plan.moves).toEqual([]);
    expect(plan.emptiedExchanges).toEqual(['hyperliquid']);
  });

  it('has nothing to do for an account already migrated: it can be run again', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { enabled: true } }),
      new Set(),
    );
    expect(plan).toMatchObject({
      moves: [],
      emptiedExchanges: [],
      refusals: [],
    });
  });

  it('has nothing to do for an account without tradingSettings', () => {
    expect(planPairsMigration(account(undefined), new Set())).toMatchObject({
      moves: [],
      emptiedExchanges: [],
      refusals: [],
    });
  });

  // Avant les types partagés 0.36.0, `exitBehavior` vivait sur la paire. Une
  // telle paire n'est ni traduite ni écartée : elle bloque son compte.
  it('refuses the whole account for a single pair in an older shape, and names it', () => {
    const plan = planPairsMigration(
      account({
        hyperliquid: {
          pairs: [BTC, { ...ETH, exitBehavior: 'NEVER' }],
        },
      }),
      new Set(),
    );

    expect(plan.refusals).toEqual([
      'hyperliquid/ETH: UNKNOWN_FIELD (exitBehavior).',
    ]);
  });

  it('refuses two pairs of the same name on one exchange', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { pairs: [BTC, { ...BTC, interval: '15' }] } }),
      new Set(),
    );
    expect(plan.refusals).toEqual([
      'hyperliquid/BTC: two pairs share this name on hyperliquid.',
    ]);
  });

  it('refuses a pair the collection already holds, instead of choosing one', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { pairs: [BTC] } }),
      new Set(['hyperliquid/BTC']),
    );
    expect(plan.refusals).toEqual([
      'hyperliquid/BTC: the collection already has this pair.',
    ]);
  });

  it('names a pair without a name by its position', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { pairs: [BTC, 'oops'] } }),
      new Set(),
    );
    expect(plan.refusals).toEqual(['hyperliquid/#2: NOT_AN_OBJECT.']);
  });

  it('refuses an exchange key the contract would not accept', () => {
    const plan = planPairsMigration(
      account({ Hyperliquid: { pairs: [BTC] } }),
      new Set(),
    );
    expect(plan.refusals).toEqual([
      expect.stringContaining('Hyperliquid: the exchange key does not match'),
    ]);
  });

  it('refuses a pairs field that is not a list', () => {
    const plan = planPairsMigration(
      account({ hyperliquid: { pairs: { BTC } } }),
      new Set(),
    );
    expect(plan.refusals).toEqual(['hyperliquid: pairs is not a list.']);
  });
});

describe('describePlan', () => {
  it('tells, pair by pair, what would move and how large it is', () => {
    const lines = describePlan(
      planPairsMigration(
        account({ hyperliquid: { enabled: true, pairs: [ETH] } }),
        new Set(),
      ),
    );
    expect(lines).toEqual([
      'alice (507f1f77bcf86cd799439011): 1 pair(s) to move:',
      `  - hyperliquid/ETH 15, ratio 3, disabled, strategy "Basic HMA 9X21", ${JSON.stringify(ETH).length} chars`,
    ]);
  });

  it('says plainly that a refused account is not migrated', () => {
    const lines = describePlan(
      planPairsMigration(
        account({ hyperliquid: { pairs: [BTC, BTC] } }),
        new Set(),
      ),
    );
    expect(lines[0]).toBe(
      'alice (507f1f77bcf86cd799439011): NOT migrated, 1 refusal(s):',
    );
  });

  it('says when there is nothing to move', () => {
    expect(
      describePlan(planPairsMigration(account({ hyperliquid: {} }), new Set())),
    ).toEqual(['alice (507f1f77bcf86cd799439011): nothing to move.']);
  });
});
