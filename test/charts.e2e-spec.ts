import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  CHART_LAYOUT_TRACE_RETENTION_DAYS,
  CHART_LAYOUTS_ROUTE,
  MAX_CHART_LAYOUTS,
  type ChartLayoutDocument,
  type ChartLayoutRecord,
} from '@syldel/trading-shared-types';
import { AppModule } from './../src/app.module';
import { User } from '../src/users/user.schema';
import { ChartLayout } from '../src/charts/chart-layout.schema';
import { WORKSPACE_CONNECTION } from '../src/database/workspace-connection';
import { corsOptionsFor, PREFLIGHT_MAX_AGE_SECONDS } from '../src/cors-options';
import { generateServiceToken, generateUserToken } from './helpers/jwt.helper';

/**
 * Les charts de la watchlist, de bout en bout, sur un vrai `mongod` (en
 * mémoire) : l'index unique par paire, l'écriture conditionnée sur la version
 * et la paire passée dans la requête ne se prouvent pas sur un double.
 *
 * Les adresses sont construites depuis `CHART_LAYOUTS_ROUTE`, la constante du
 * contrat : un contrôleur monté ailleurs fait tomber ces tests.
 *
 * Les fichiers e2e partagent le `mongod` : ce fichier ne touche qu'à ses
 * propres comptes (`charts-e2e-…`) et à leurs charts.
 */
describe('Chart layouts (e2e)', () => {
  /** Une origine de l'app, permise comme `CORS_ORIGINS` le fait en production. */
  const APP_ORIGIN = 'http://localhost:4200';

  let app: INestApplication<App>;
  let userModel: Model<User>;
  let chartModel: Model<ChartLayout>;

  let counter = 0;

  function documentOf(
    coin: string,
    overrides: Partial<ChartLayoutDocument> = {},
  ): ChartLayoutDocument {
    return {
      coin,
      interval: '4h',
      addedAt: 1_795_000_000_000,
      updatedAt: 1_795_000_100_000,
      schemaVersion: 1,
      layout: {
        activeIndicators: [
          {
            id: 'ema-6f1c2b9e-1d4a-4c55-9a51-2f7f3c0b8e11',
            request: { name: 'ema', period: 21 },
            visible: true,
            color: '#2962FF',
            // Un objet vide : Mongoose le retirerait sans `minimize: false`.
            subFieldStyles: {},
          },
        ],
        strategyRefs: [],
        expressionRefs: [],
      },
      ...overrides,
    };
  }

  /** Un compte réel : la suppression d'un compte doit retirer ses charts. */
  async function account(): Promise<{
    id: string;
    token: string;
    wallet: string;
  }> {
    counter += 1;
    const wallet = `0x${counter.toString(16).padStart(8, '0').padStart(40, 'c')}`;
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: wallet,
      username: `charts-e2e-${counter}`,
      password: 'not-a-hash',
      tradingSettings: { hyperliquid: { enabled: true } },
      createdAt: now,
      updatedAt: now,
    });
    const id = String(insertedId);
    return {
      id,
      wallet,
      token: generateUserToken(process.env.JWT_USER_SECRET!, id),
    };
  }

  const server = () => request(app.getHttpServer());

  /** La paire échappée, comme `encodeURIComponent` ; `query` donné tel quel sinon. */
  const address = (coin: string) =>
    `${CHART_LAYOUTS_ROUTE}?coin=${encodeURIComponent(coin)}`;

  const put = (token: string, url: string, body: unknown) =>
    server()
      .put(url)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  const del = (token: string, url: string) =>
    server().delete(url).set('Authorization', `Bearer ${token}`);

  const list = async (token: string) =>
    (
      await server()
        .get(CHART_LAYOUTS_ROUTE)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as ChartLayoutRecord[];

  async function store(
    token: string,
    document: ChartLayoutDocument,
  ): Promise<ChartLayoutRecord> {
    const res = await put(token, address(document.coin), {
      document,
      expectedVersion: 0,
    }).expect(200);
    return res.body as ChartLayoutRecord;
  }

  beforeAll(async () => {
    process.env.JWT_USER_SECRET = 'a1'.repeat(32);
    process.env.JWT_SERVICE_SECRET = 'b2'.repeat(32);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Le CORS de `main.ts`, que `createNestApplication` ne pose pas : la lecture conditionnelle en
    // dépend, d'une autre origine.
    app.enableCors(corsOptionsFor([APP_ORIGIN]));
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    userModel = app.get(getModelToken(User.name));
    chartModel = app.get(getModelToken(ChartLayout.name, WORKSPACE_CONNECTION));
  });

  afterAll(async () => {
    const mine = await userModel
      .find({ username: /^charts-e2e-/ })
      .select('_id')
      .lean();
    await chartModel.deleteMany({
      ownerId: { $in: mine.map((user) => String(user._id)) },
    });
    await userModel.deleteMany({ username: /^charts-e2e-/ });
    await app.close();
  });

  /**
   * La lecture conditionnelle de l'app (étape 5c de `docs/watchlist/account-sync.md`) repose sur
   * ce qu'Express fait de lui-même — un ETag faible calculé sur le corps, un `304` sans corps — et
   * sur le CORS qui laisse l'app lire cet ETag. Mesuré le 2026-12-15 ; figé ici, pour qu'une mise à
   * jour d'Express ou un réglage `etag` ne le retire pas en silence.
   */
  // Le navigateur garde la liste et la revalide seul, par l'ETag : l'app n'en sait rien. Il ne le
  // fait que si le compte pose un ETag et répond `304` ; une mise à jour d'Express ou un réglage
  // `etag` les retirerait sans un mot.
  describe('read again by the browser', () => {
    const read = (token: string, etag?: string) => {
      const call = server()
        .get(CHART_LAYOUTS_ROUTE)
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', APP_ORIGIN);
      return etag === undefined ? call : call.set('If-None-Match', etag);
    };

    it('gives the list a weak ETag', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));

      const res = await read(token).expect(200);

      expect(res.headers['etag']).toMatch(/^W\/"[^"]+"$/);
    });

    it('answers 304 without a body when the list did not change', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      const etag = (await read(token).expect(200)).headers['etag'];

      const res = await read(token, etag).expect(304);

      expect(res.text ?? '').toBe('');
    });

    it('gives the whole list and another ETag once a chart was written', async () => {
      const { token } = await account();
      const btc = await store(token, documentOf('BTC'));
      const etag = (await read(token).expect(200)).headers['etag'];
      await put(token, address('BTC'), {
        document: documentOf('BTC', { interval: '1d' }),
        expectedVersion: btc.version,
      }).expect(200);

      const res = await read(token, etag).expect(200);

      expect(res.headers['etag']).not.toBe(etag);
      expect((res.body as ChartLayoutRecord[])[0].interval).toBe('1d');
    });

    // Un ETag se calcule sur le corps : celui d'un autre compte ne vaut rien ici.
    it('does not answer 304 to the ETag of another account’s list', async () => {
      const mine = await account();
      const theirs = await account();
      await store(mine.token, documentOf('BTC'));
      await store(theirs.token, documentOf('ETH'));
      const etag = (await read(theirs.token).expect(200)).headers['etag'];

      await read(mine.token, etag).expect(200);
    });

    // Deux wallets lisent la même adresse : la liste ne se ressert jamais sans redemander.
    it('must be asked again before each use, a 304 included', async () => {
      const { token } = await account();
      const list = await read(token).expect(200);
      const notModified = await read(token, list.headers['etag']).expect(304);

      expect(list.headers['cache-control']).toBe('no-cache');
      expect(notModified.headers['cache-control']).toBe('no-cache');
    });

    it('lets the app in from its origin, and the browser keep that permission', async () => {
      const res = await server()
        .options(CHART_LAYOUTS_ROUTE)
        .set('Origin', APP_ORIGIN)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization')
        .expect(204);

      expect(res.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
      expect(res.headers['access-control-allow-headers']).toMatch(
        /authorization/i,
      );
      expect(res.headers['access-control-max-age']).toBe(
        String(PREFLIGHT_MAX_AGE_SECONDS),
      );
    });

    it('lets no other origin read the list', async () => {
      const { token } = await account();

      const res = await server()
        .get(CHART_LAYOUTS_ROUTE)
        .set('Authorization', `Bearer ${token}`)
        .set('Origin', 'https://elsewhere.example')
        .expect(200);

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('its database', () => {
    it('stores the charts in the workspace database, apart from the accounts', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));

      const workspace = app.get<Connection>(
        getConnectionToken(WORKSPACE_CONNECTION),
      );
      const accounts = app.get<Connection>(getConnectionToken());
      expect(workspace.db!.databaseName).toBe('workspace-test');
      const collections = await accounts.db!.listCollections().toArray();
      expect(collections.map((c) => c.name)).not.toContain('chart_layouts');
    });
  });

  describe('the pair, which travels in the query', () => {
    // Mesuré le 2026-12-15 : toute paire spot a un `/`. Angular l'envoie tel quel,
    // `encodeURIComponent` en `%2F` ; le compte doit lire la même paire.
    it('reads a spot pair the same, its slash escaped or not', async () => {
      const { token } = await account();
      const created = await put(
        token,
        `${CHART_LAYOUTS_ROUTE}?coin=HYPE/USDC`,
        {
          document: documentOf('HYPE/USDC'),
          expectedVersion: 0,
        },
      ).expect(200);
      expect((created.body as ChartLayoutRecord).coin).toBe('HYPE/USDC');

      const replaced = await put(
        token,
        `${CHART_LAYOUTS_ROUTE}?coin=HYPE%2FUSDC`,
        { document: documentOf('HYPE/USDC'), expectedVersion: 1 },
      ).expect(200);
      expect((replaced.body as ChartLayoutRecord).version).toBe(2);

      expect((await list(token)).map((record) => record.coin)).toEqual([
        'HYPE/USDC',
      ]);
    });

    it('reads a HIP-3 pair with its dex, its colon escaped or not', async () => {
      const { token } = await account();
      await put(token, `${CHART_LAYOUTS_ROUTE}?coin=xyz:BRENTOIL`, {
        document: documentOf('xyz:BRENTOIL'),
        expectedVersion: 0,
      }).expect(200);

      const trace = await del(
        token,
        `${CHART_LAYOUTS_ROUTE}?coin=xyz%3ABRENTOIL&expectedVersion=1`,
      ).expect(200);
      expect((trace.body as ChartLayoutRecord).coin).toBe('xyz:BRENTOIL');
    });

    // `kPEPE` est un nom d'Hyperliquid : une paire ne se compare pas sans sa casse.
    it('keeps the case of a pair: two pairs that differ by it are two charts', async () => {
      const { token } = await account();
      await store(token, documentOf('kPEPE'));
      await store(token, documentOf('KPEPE'));

      expect((await list(token)).map((record) => record.coin)).toEqual([
        'kPEPE',
        'KPEPE',
      ]);
    });

    it.each([
      ['no pair', CHART_LAYOUTS_ROUTE],
      ['two pairs', `${CHART_LAYOUTS_ROUTE}?coin=BTC&coin=ETH`],
      ['a malformed pair', `${CHART_LAYOUTS_ROUTE}?coin=BTC%20ETH`],
    ])('refuses an address with %s', async (_label, url) => {
      const { token } = await account();
      const res = await put(token, url, {
        document: documentOf('BTC'),
        expectedVersion: 0,
      }).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_CHART_LAYOUT',
        issues: [
          expect.objectContaining({ code: 'INVALID_COIN', field: 'coin' }),
        ],
      });
    });

    it('refuses a chart sent to the address of another pair', async () => {
      const { token } = await account();
      const res = await put(token, address('ETH'), {
        document: documentOf('BTC'),
        expectedVersion: 0,
      }).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_CHART_LAYOUT',
        issues: [expect.objectContaining({ code: 'COIN_MISMATCH' })],
      });
      expect(await list(token)).toEqual([]);
    });

    // Le chemin ne porte jamais la paire : une adresse à l'ancienne ne mène nulle part.
    it('has no route with the pair in the path', async () => {
      const { token } = await account();
      await put(token, `${CHART_LAYOUTS_ROUTE}/BTC`, {
        document: documentOf('BTC'),
        expectedVersion: 0,
      }).expect(404);
    });
  });

  describe('a first write', () => {
    it('stores the chart as written, in version 1, alive', async () => {
      const { token } = await account();
      const document = documentOf('ETH');
      const before = Date.now();
      const stored = await store(token, document);

      expect(stored).toEqual({
        ...document,
        version: 1,
        storedAt: expect.any(String) as string,
        deletedAt: null,
      });
      expect(Date.parse(stored.storedAt)).toBeGreaterThanOrEqual(before - 1000);
      expect(await list(token)).toEqual([stored]);
    });

    // Un chart par paire : le second appareil apprend ce que le premier a rangé.
    it('refuses a creation of a pair already stored, and returns what the account holds', async () => {
      const { token } = await account();
      const stored = await store(token, documentOf('SOL'));

      const res = await put(token, address('SOL'), {
        document: documentOf('SOL', { interval: '1d' }),
        expectedVersion: 0,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: stored,
      });
    });

    it('lets exactly one of two simultaneous creations of the same pair through', async () => {
      const { token } = await account();
      const body = { document: documentOf('AVAX'), expectedVersion: 0 };

      const statuses = (
        await Promise.all([
          put(token, address('AVAX'), body),
          put(token, address('AVAX'), body),
        ])
      ).map((res) => res.status);

      expect(statuses.sort()).toEqual([200, 409]);
      expect(await list(token)).toHaveLength(1);
    });

    // Le document de la watchlist au 2026-12-15 porte ses listes à plat : le contrat les veut dans `layout`.
    it('refuses an invalid chart, naming every issue under document.', async () => {
      const { token } = await account();
      const { layout, ...envelope } = documentOf('BTC', { interval: '4H' });
      const res = await put(token, address('BTC'), {
        document: { ...envelope, ...layout },
        expectedVersion: 0,
      }).expect(400);

      const body = res.body as { code: string; issues: { field: string }[] };
      expect(body.code).toBe('INVALID_CHART_LAYOUT');
      expect(body.issues.map((issue) => issue.field)).toEqual([
        'document.activeIndicators',
        'document.strategyRefs',
        'document.expressionRefs',
        'document.interval',
        'document.layout',
      ]);
      expect(await list(token)).toEqual([]);
    });

    it('refuses a request without a token', async () => {
      await server()
        .put(address('BTC'))
        .send({ document: documentOf('BTC'), expectedVersion: 0 })
        .expect(401);
    });
  });

  describe('replacing a chart', () => {
    // Le chart entier remplace le précédent : rien de la configuration d'avant ne survit.
    it('replaces the whole chart and moves to the next version', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      const next = documentOf('BTC', {
        interval: '1h',
        updatedAt: 1_795_000_200_000,
        layout: { activeIndicators: [], strategyRefs: [], expressionRefs: [] },
      });

      const res = await put(token, address('BTC'), {
        document: next,
        expectedVersion: 1,
      }).expect(200);

      expect(res.body).toEqual({
        ...next,
        version: 2,
        storedAt: expect.any(String) as string,
        deletedAt: null,
      });
    });

    it('refuses a stale version, and returns what the account holds', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      const second = (
        await put(token, address('BTC'), {
          document: documentOf('BTC', { interval: '1d' }),
          expectedVersion: 1,
        }).expect(200)
      ).body as ChartLayoutRecord;

      const res = await put(token, address('BTC'), {
        document: documentOf('BTC', { interval: '15m' }),
        expectedVersion: 1,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: second,
      });
    });

    it('lets exactly one of two simultaneous writes of the same version through', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));

      const statuses = (
        await Promise.all(
          ['1h', '1d'].map((interval) =>
            put(token, address('BTC'), {
              document: documentOf('BTC', { interval }),
              expectedVersion: 1,
            }),
          ),
        )
      ).map((res) => res.status);

      expect(statuses.sort()).toEqual([200, 409]);
    });
  });

  describe('removing a chart', () => {
    const removal = (coin: string, version: unknown) =>
      `${address(coin)}&expectedVersion=${String(version)}`;

    it('marks the chart instead of erasing it: content kept, dated, next version', async () => {
      const { token } = await account();
      const stored = await store(token, documentOf('BTC'));

      const res = await del(token, removal('BTC', 1)).expect(200);
      const trace = res.body as ChartLayoutRecord;

      expect(trace).toEqual({
        ...stored,
        version: 2,
        storedAt: expect.any(String) as string,
        deletedAt: expect.any(String) as string,
      });
      expect(await list(token)).toEqual([trace]);
    });

    it('returns a trace removed again at its version unchanged', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      const trace = (await del(token, removal('BTC', 1)).expect(200))
        .body as ChartLayoutRecord;

      const replay = await del(token, removal('BTC', 2)).expect(200);

      expect(replay.body).toEqual(trace);
    });

    it('refuses to remove a version that changed elsewhere', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      await put(token, address('BTC'), {
        document: documentOf('BTC', { interval: '1d' }),
        expectedVersion: 1,
      }).expect(200);

      const res = await del(token, removal('BTC', 1)).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: expect.objectContaining({
          version: 2,
          deletedAt: null,
        }) as unknown,
      });
    });

    it('answers a removal of a pair the account never stored with a conflict whose current is null', async () => {
      const { token } = await account();

      const res = await del(token, removal('DOGE', 1)).expect(409);

      expect(res.body).toEqual({
        code: 'STALE_VERSION',
        message:
          'The account holds no chart for this pair: it was never stored, or its removal trace was purged.',
        current: null,
      });
    });

    // Rajouter une paire retirée écrit sur sa trace, à sa version.
    it('brings a trace back to life when written at its version', async () => {
      const { token } = await account();
      await store(token, documentOf('BTC'));
      await del(token, removal('BTC', 1)).expect(200);

      const res = await put(token, address('BTC'), {
        document: documentOf('BTC', { interval: '1d' }),
        expectedVersion: 2,
      }).expect(200);

      expect(res.body).toMatchObject({
        interval: '1d',
        version: 3,
        deletedAt: null,
      });
    });

    it.each([
      ['0', 0],
      ['not whole', '1.0'],
      ['not a number', 'abc'],
    ])(
      'refuses an expected version that is %s',
      async (_label, expectedVersion) => {
        const { token } = await account();
        await store(token, documentOf('BTC'));

        const res = await del(token, removal('BTC', expectedVersion)).expect(
          400,
        );

        expect(res.body).toMatchObject({
          code: 'INVALID_CHART_LAYOUT',
          issues: [
            expect.objectContaining({ code: 'INVALID_EXPECTED_VERSION' }),
          ],
        });
      },
    );

    it('refuses a removal whose address names no pair', async () => {
      const { token } = await account();

      const res = await del(
        token,
        `${CHART_LAYOUTS_ROUTE}?expectedVersion=1`,
      ).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_CHART_LAYOUT',
        issues: [expect.objectContaining({ code: 'INVALID_COIN' })],
      });
    });
  });

  describe('the limit of charts per account', () => {
    /** Remplit le compte jusqu'à la limite, traces comprises, sans passer par la route. */
    async function fill(owner: string) {
      const now = new Date();
      await chartModel.collection.insertMany(
        Array.from({ length: MAX_CHART_LAYOUTS }, (_, index) => ({
          ...documentOf(`FILL${index}`),
          ownerId: owner,
          version: 1,
          storedAt: now,
          // Une trace sur deux : elles comptent comme les charts vivants.
          deletedAt: index % 2 === 0 ? now : null,
        })),
      );
    }

    it('refuses a new pair once the account holds the limit, traces included', async () => {
      const { id, token } = await account();
      await fill(id);

      const res = await put(token, address('BTC'), {
        document: documentOf('BTC'),
        expectedVersion: 0,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'CHART_LAYOUTS_FULL',
        limit: MAX_CHART_LAYOUTS,
      });
    });

    // Une paire déjà rangée n'est pas une création : son conflit passe avant la limite.
    it('answers a pair already stored with a conflict, even at the limit', async () => {
      const { id, token } = await account();
      await fill(id);

      const res = await put(token, address('FILL1'), {
        document: documentOf('FILL1'),
        expectedVersion: 0,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: expect.objectContaining({
          coin: 'FILL1',
          version: 1,
        }) as unknown,
      });
    });
  });

  describe('the purge of removal traces', () => {
    // L'effacement lui-même est celui de MongoDB, mesuré pour la bibliothèque
    // (`strategies.e2e-spec.ts`) : ici, l'index et sa durée.
    it('declares a TTL index on deletedAt for the agreed retention', async () => {
      const indexes = await chartModel.collection.indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: 'trace_purge',
          key: { deletedAt: 1 },
          expireAfterSeconds: CHART_LAYOUT_TRACE_RETENTION_DAYS * 24 * 60 * 60,
        }),
      );
    });

    it('declares one chart per pair and per account', async () => {
      const indexes = await chartModel.collection.indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: 'owner_coin',
          key: { ownerId: 1, coin: 1 },
          unique: true,
        }),
      );
    });
  });

  describe('one account, its own charts', () => {
    it('neither lists, writes nor removes the chart of another account', async () => {
      const owner = await account();
      const other = await account();
      const stored = await store(owner.token, documentOf('BTC'));

      expect(await list(other.token)).toEqual([]);
      await put(other.token, address('BTC'), {
        document: documentOf('BTC'),
        expectedVersion: 1,
      }).expect(409);
      await del(other.token, `${address('BTC')}&expectedVersion=1`).expect(409);

      expect(await list(owner.token)).toEqual([stored]);
    });

    it('allows the same pair on two accounts', async () => {
      const first = await account();
      const second = await account();

      await store(first.token, documentOf('BTC'));
      await store(second.token, documentOf('BTC'));
    });
  });

  describe('deleting an account', () => {
    it('removes all its charts, traces included', async () => {
      const { id, token, wallet } = await account();
      await store(token, documentOf('BTC'));
      await store(token, documentOf('ETH'));
      await del(token, `${address('ETH')}&expectedVersion=1`).expect(200);
      expect(await list(token)).toHaveLength(2);

      await server()
        .delete(`/internal/users/by-wallet/${wallet}`)
        .set(
          'Authorization',
          `Bearer ${generateServiceToken(process.env.JWT_SERVICE_SECRET!, ['users:write'])}`,
        )
        .expect(200);

      expect(await chartModel.countDocuments({ ownerId: id })).toBe(0);
    });
  });
});
