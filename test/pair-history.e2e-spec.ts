import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  MAX_PAIR_HISTORY_DECISIONS,
  MAX_PAIR_HISTORY_WINDOW_MS,
  PAIR_HISTORY_ROUTE,
  PAIR_HISTORY_SCOPE,
  type PairHistory,
} from '@syldel/trading-shared-types';
import { AppModule } from './../src/app.module';
import { Pair } from '../src/pairs/pair.schema';
import { PairVersion } from '../src/pairs/pair-version.schema';
import { ExchangeSwitchEntry } from '../src/pairs/exchange-switch.schema';
import { BotDecisionEntry } from '../src/pairs/bot-decision.schema';
import { generateServiceToken } from './helpers/jwt.helper';

/**
 * L'historique d'une paire (étape 5a), de bout en bout, sur un vrai `mongod`
 * (en mémoire) : les bornes d'une période et d'une fenêtre se jouent dans les
 * requêtes elles-mêmes, qu'un double mentirait.
 *
 * Les fichiers e2e partagent la base : ce fichier ne touche qu'à son propre
 * compte (`OWNER`) et à ses documents.
 */
describe('Pair history (e2e)', () => {
  let app: INestApplication<App>;
  let pairModel: Model<Pair>;
  let versionModel: Model<PairVersion>;
  let switchModel: Model<ExchangeSwitchEntry>;
  let decisionModel: Model<BotDecisionEntry>;

  const H = 3_600_000;
  const D = 24 * H;
  const T0 = 1_796_878_800_000;
  const OWNER = '5a5a5a5a5a5a5a5a5a5a5a01';
  const OTHER_OWNER = '5a5a5a5a5a5a5a5a5a5a5a02';
  /** Trois versions : 1 et 2 archivées, 3 courante. */
  const PAIR = 'pr_5a00000000000000000000a1';
  /** Supprimée : deux versions archivées, la dernière par la suppression. */
  const DELETED = 'pr_5a00000000000000000000a2';
  /** Pour la borne du nombre de décisions. */
  const CROWDED = 'pr_5a00000000000000000000a3';
  const STRATEGY = { preset: 'hma-9-21', settings: {} };

  const at = (time: number) => new Date(time);
  const stored = (
    pairId: string,
    name: string,
    version: number,
    from: number,
  ) => ({
    pairId,
    ownerId: OWNER,
    exchange: 'hyperliquid',
    name,
    ratio: 1,
    enabled: true,
    interval: '15',
    strategy: { ...STRATEGY, version },
    // Gardée au compte, jamais rendue au bot (`botPairOf`).
    provenance: {
      strategyId: 'st_5a00000000000000000000b1',
      version: 7,
      name: 'HMA',
    },
    version,
    createdAt: at(T0 - 30 * D),
    storedAt: at(from),
  });

  let counter = 0;
  const decision = (
    pairId: string,
    candle: number,
    sentAt: number,
    action: 'enter' | 'exit' = 'enter',
  ) => {
    counter += 1;
    return {
      decisionId: `bd_5a${counter.toString(16).padStart(22, '0')}`,
      ownerId: OWNER,
      pairId,
      pairVersion: 3,
      coin: 'xyz:BRENTOIL',
      interval: '15',
      action,
      side: 'LONG',
      decisionCandleTime: candle,
      sentAt,
      cause:
        action === 'enter'
          ? { kind: 'signal', branches: [0] }
          : { kind: 'exit-rule', decidedAt: candle },
      trace: { rule: 'rules.long.entry', time: candle, root: {} },
      orders: [{ oid: 635375960368, tif: 'Alo', filledBase: '0.25' }],
      filledBase: '0.25',
      fullyFilled: true,
      sharedTypesVersion: '0.56.0',
      receivedAt: at(sentAt + 400),
    };
  };

  const token = (scope = [PAIR_HISTORY_SCOPE]) =>
    generateServiceToken(process.env.JWT_SERVICE_SECRET!, scope);
  const get = (query: Record<string, string | number>, scope?: string[]) =>
    request(app.getHttpServer())
      .get(PAIR_HISTORY_ROUTE)
      .query(query)
      .set('Authorization', `Bearer ${token(scope)}`);
  const window = (pairId: string, from: number, to: number) => ({
    ownerId: OWNER,
    pairId,
    from,
    to,
  });
  const read = async (pairId: string, from: number, to: number) =>
    (await get(window(pairId, from, to)).expect(200)).body as PairHistory;

  beforeAll(async () => {
    process.env.JWT_USER_SECRET = 'a1'.repeat(32);
    process.env.JWT_SERVICE_SECRET = 'b2'.repeat(32);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    pairModel = app.get(getModelToken(Pair.name));
    versionModel = app.get(getModelToken(PairVersion.name));
    switchModel = app.get(getModelToken(ExchangeSwitchEntry.name));
    decisionModel = app.get(getModelToken(BotDecisionEntry.name));

    // PAIR : v1 [T0-10j, T0-5j), v2 [T0-5j, T0+2h), v3 depuis T0+2h.
    // Rangées dans le désordre : c'est la lecture qui trie par numéro.
    await versionModel.create([
      {
        ...stored(PAIR, 'xyz:BRENTOIL', 2, T0 - 5 * D),
        validTo: at(T0 + 2 * H),
        endedBy: 'replaced',
      },
      {
        ...stored(PAIR, 'xyz:BRENTOIL', 1, T0 - 10 * D),
        validTo: at(T0 - 5 * D),
        endedBy: 'replaced',
      },
      // DELETED : v1 [T0-10j, T0-2j), v2 [T0-2j, T0-1j), supprimée à T0-1j.
      {
        ...stored(DELETED, 'xyz:MU', 2, T0 - 2 * D),
        validTo: at(T0 - D),
        endedBy: 'deleted',
      },
      {
        ...stored(DELETED, 'xyz:MU', 1, T0 - 10 * D),
        validTo: at(T0 - 2 * D),
        endedBy: 'replaced',
      },
    ]);
    await pairModel.create([
      stored(PAIR, 'xyz:BRENTOIL', 3, T0 + 2 * H),
      stored(CROWDED, 'BTC', 1, T0 - 10 * D),
    ]);
    await switchModel.create([
      {
        ownerId: OWNER,
        exchange: 'hyperliquid',
        from: null,
        to: true,
        at: at(T0 - 3 * D),
      },
      {
        ownerId: OWNER,
        exchange: 'hyperliquid',
        from: true,
        to: false,
        at: at(T0 - D),
      },
      {
        ownerId: OWNER,
        exchange: 'hyperliquid',
        from: false,
        to: true,
        at: at(T0 + 3 * H),
      },
      {
        ownerId: OWNER,
        exchange: 'hyperliquid',
        from: true,
        to: false,
        at: at(T0 + 2 * D),
      },
      // Un autre exchange, et un autre compte : jamais rendus.
      {
        ownerId: OWNER,
        exchange: 'kraken',
        from: null,
        to: true,
        at: at(T0 + H),
      },
      {
        ownerId: OTHER_OWNER,
        exchange: 'hyperliquid',
        from: null,
        to: true,
        at: at(T0 + H),
      },
    ]);
  });

  afterAll(async () => {
    await Promise.all([
      pairModel.deleteMany({ ownerId: OWNER }),
      versionModel.deleteMany({ ownerId: OWNER }),
      switchModel.deleteMany({ ownerId: { $in: [OWNER, OTHER_OWNER] } }),
      decisionModel.deleteMany({ ownerId: OWNER }),
    ]);
    await app.close();
  });

  describe('the versions', () => {
    it('gives every version whose period meets the window, in order, as the bot reads a pair', async () => {
      const history = await read(PAIR, T0, T0 + D);

      expect(history).toMatchObject({
        ownerId: OWNER,
        pairId: PAIR,
        exchange: 'hyperliquid',
        from: T0,
        to: T0 + D,
      });
      // Exact : ni provenance, ni compte, ni dates de la paire.
      expect(history.versions).toEqual([
        {
          id: PAIR,
          version: 2,
          name: 'xyz:BRENTOIL',
          ratio: 1,
          enabled: true,
          interval: '15',
          strategy: { ...STRATEGY, version: 2 },
          validFrom: T0 - 5 * D,
          validTo: T0 + 2 * H,
          endedBy: 'replaced',
        },
        {
          id: PAIR,
          version: 3,
          name: 'xyz:BRENTOIL',
          ratio: 1,
          enabled: true,
          interval: '15',
          strategy: { ...STRATEGY, version: 3 },
          validFrom: T0 + 2 * H,
          validTo: null,
          endedBy: null,
        },
      ]);
    });

    // Une période se lit [validFrom, validTo) : celle qui finit à `from` ne la
    // croise pas, celle qui commence à `to` non plus.
    it('leaves out a period that ends where the window starts, or starts where it ends', async () => {
      const history = await read(PAIR, T0 - 5 * D, T0 + 2 * H);
      expect(history.versions.map((version) => version.version)).toEqual([2]);
    });

    it('leaves out the versions that start where the window ends, the current one included', async () => {
      const history = await read(PAIR, T0 - 12 * D, T0 - 5 * D);
      expect(history.versions.map((version) => version.version)).toEqual([1]);
    });

    it('still answers for a deleted pair, with the deletion that ended it', async () => {
      const history = await read(DELETED, T0 - 3 * D, T0);
      expect(
        history.versions.map(({ version, endedBy }) => ({ version, endedBy })),
      ).toEqual([
        { version: 1, endedBy: 'replaced' },
        { version: 2, endedBy: 'deleted' },
      ]);
    });

    // Elle a existé : la fenêtre d'après sa suppression est vide, pas inconnue.
    it('answers with no version a window after the deletion, not with an unknown pair', async () => {
      const history = await read(DELETED, T0, T0 + D);
      expect(history).toMatchObject({ exchange: 'hyperliquid', versions: [] });
    });

    it('refuses a pair the account never had, rather than three empty lists', async () => {
      const res = await get(
        window('pr_5a00000000000000000000ff', T0, T0 + D),
      ).expect(404);
      expect(res.body).toMatchObject({ code: 'PAIR_NOT_FOUND' });
    });

    it('refuses the pair of another account as unknown', async () => {
      const res = await get({
        ...window(PAIR, T0, T0 + D),
        ownerId: OTHER_OWNER,
      }).expect(404);
      expect(res.body).toMatchObject({ code: 'PAIR_NOT_FOUND' });
    });
  });

  describe('the exchange switch', () => {
    it('gives the last change before the window, then those within it', async () => {
      const history = await read(PAIR, T0, T0 + D);
      expect(history.exchangeSwitches).toEqual([
        { from: true, to: false, at: T0 - D },
        { from: false, to: true, at: T0 + 3 * H },
      ]);
    });

    // [from, to) : le changement posé à `from` est dans la fenêtre, celui posé à `to` non.
    it('keeps a first switch without a former value as null, and leaves out the one at the end', async () => {
      const history = await read(PAIR, T0 - 3 * D, T0 - D);
      expect(history.exchangeSwitches).toEqual([
        { from: null, to: true, at: T0 - 3 * D },
      ]);
    });
    it('counts a change made at the start of the window within it, not before it', async () => {
      const history = await read(PAIR, T0 - D, T0);
      expect(history.exchangeSwitches).toEqual([
        { from: null, to: true, at: T0 - 3 * D },
        { from: true, to: false, at: T0 - D },
      ]);
    });
  });

  describe('the decisions', () => {
    const atStart = decision(PAIR, T0, T0 + 15 * 60_000 + 31_000);

    beforeAll(async () => {
      const candle = T0 + 4 * H;
      await decisionModel.insertMany([
        // Rangées dans le désordre : c'est la lecture qui trie.
        decision(PAIR, candle, candle + 15 * 60_000 + 40_000, 'enter'),
        decision(PAIR, candle, candle + 15 * 60_000 + 31_000, 'exit'),
        atStart,
        // Hors fenêtre : une milliseconde avant `from`, et à `to`.
        decision(PAIR, T0 - 1, T0 + 31_000),
        decision(PAIR, T0 + D, T0 + D + 31_000),
        {
          ...decision(PAIR, T0 + 6 * H, T0 + 6 * H + 31_000),
          orders: [],
          filledBase: null,
          fullyFilled: null,
        },
      ]);
    });

    it('gives the decisions of the window by candle, the exit of a reversal before its entry', async () => {
      const history = await read(PAIR, T0, T0 + D);
      expect(
        history.decisions.map(({ decisionCandleTime, action }) => [
          decisionCandleTime - T0,
          action,
        ]),
      ).toEqual([
        [0, 'enter'],
        [4 * H, 'exit'],
        [4 * H, 'enter'],
        [6 * H, 'enter'],
      ]);
    });

    it('gives each decision in the shape of the contract, with the time it arrived', async () => {
      const history = await read(PAIR, T0, T0 + D);
      const { decisionId, receivedAt, ...fields } = atStart;

      // Exact : ni `decisionId`, ni `_id` du document.
      expect(history.decisions[0]).toEqual({
        ...fields,
        id: decisionId,
        receivedAt: receivedAt.getTime(),
      });
    });

    it('keeps an unknown result as null', async () => {
      const history = await read(PAIR, T0 + 6 * H, T0 + 7 * H);
      expect(history.decisions).toEqual([
        expect.objectContaining({
          orders: [],
          filledBase: null,
          fullyFilled: null,
        }),
      ]);
    });
  });

  describe('the bounds', () => {
    it(`gives ${MAX_PAIR_HISTORY_DECISIONS} decisions, and refuses one more rather than cutting the list`, async () => {
      const candles = Array.from(
        { length: MAX_PAIR_HISTORY_DECISIONS },
        (_, i) => T0 + i * 60_000,
      );
      await decisionModel.insertMany(
        candles.map((candle) => decision(CROWDED, candle, candle + 31_000)),
      );

      const full = await read(CROWDED, T0, T0 + D);
      expect(full.decisions).toHaveLength(MAX_PAIR_HISTORY_DECISIONS);

      const last = T0 + MAX_PAIR_HISTORY_DECISIONS * 60_000;
      await decisionModel.insertMany([decision(CROWDED, last, last + 31_000)]);
      const res = await get(window(CROWDED, T0, T0 + D)).expect(400);
      expect(res.body).toMatchObject({ code: 'TOO_MANY_DECISIONS' });
    });

    it('takes a window of 31 days, and refuses one millisecond more', async () => {
      await get(window(PAIR, T0, T0 + MAX_PAIR_HISTORY_WINDOW_MS)).expect(200);
      const res = await get(
        window(PAIR, T0, T0 + MAX_PAIR_HISTORY_WINDOW_MS + 1),
      ).expect(400);
      expect(res.body).toMatchObject({
        code: 'INVALID_PAIR_HISTORY_QUERY',
        issues: [expect.objectContaining({ code: 'WINDOW_TOO_LONG' })],
      });
    });

    it('refuses a window that ends where it starts, and an unknown parameter', async () => {
      const empty = await get(window(PAIR, T0, T0)).expect(400);
      expect(empty.body).toMatchObject({ code: 'INVALID_PAIR_HISTORY_QUERY' });
      const extra = await get({
        ...window(PAIR, T0, T0 + D),
        coin: 'BTC',
      }).expect(400);
      expect(extra.body).toMatchObject({
        code: 'INVALID_PAIR_HISTORY_QUERY',
        issues: [{ code: 'UNKNOWN_FIELD', field: 'coin' }],
      });
    });
  });

  describe('the access', () => {
    it('refuses the token that writes decisions, and the one that reads accounts', async () => {
      await get(window(PAIR, T0, T0 + D), ['decisions:write']).expect(403);
      await get(window(PAIR, T0, T0 + D), ['users:read']).expect(403);
    });

    it('refuses a request without a token', async () => {
      await request(app.getHttpServer())
        .get(PAIR_HISTORY_ROUTE)
        .query(window(PAIR, T0, T0 + D))
        .expect(401);
    });
  });
});
