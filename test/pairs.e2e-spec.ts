import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import type {
  ExternalUser,
  PairDocument,
  PairProvenance,
  PairRecord,
} from '@syldel/trading-shared-types';
import { AppModule } from './../src/app.module';
import { User } from '../src/users/user.schema';
import { Pair } from '../src/pairs/pair.schema';
import { PairsMigrationService } from '../src/pairs/pairs-migration.service';
import { generateServiceToken, generateUserToken } from './helpers/jwt.helper';

/**
 * Les paires du compte, de bout en bout, sur un vrai `mongod` (en mémoire) :
 * l'écriture conditionnée sur la version et l'index du nom ne se prouvent
 * pas sur un double, qui mentirait précisément sur l'atomicité.
 *
 * Les fichiers e2e partagent la base : ce fichier ne touche qu'à ses propres
 * comptes (`pairs-e2e-…`) et à leurs paires.
 */
describe('Pairs (e2e)', () => {
  let app: INestApplication<App>;
  let userModel: Model<User>;
  let pairModel: Model<Pair>;

  const PAIR: PairDocument = {
    name: 'xyz:BRENTOIL',
    ratio: 5,
    enabled: true,
    interval: '240',
    strategy: {
      name: 'Basic HMA 9X21',
      shortname: 'advanced-rules',
      exitBehavior: 'STRATEGY_SIGNAL',
      // Un objet vide : Mongoose le retirerait sans `minimize: false`.
      settings: {},
    },
  };

  /** Le document de la bibliothèque dont la stratégie a été tirée (étape 5c2). */
  const PROVENANCE: PairProvenance = {
    strategyId: 'st_3f6c2a9e-8b1d-4c7e-9a2f-5d8e1b0c4a7f',
    version: 4,
    name: 'Basic HMA 9X21',
  };

  /** Le document tel que Mongo le range, sans passer par le schéma. */
  async function storedPair(pairId: string): Promise<Record<string, unknown>> {
    const raw = await pairModel.collection.findOne({ pairId });
    if (raw === null) throw new Error(`No stored pair ${pairId}`);
    return raw;
  }

  let counter = 0;
  /**
   * Un compte inséré tel quel, sans passer par le schéma `User` : celui-ci
   * retire les objets vides à l'enregistrement, alors que l'app écrivait
   * `tradingSettings` par un `$set`, qui les garde. Un compte créé par le
   * modèle ne ressemblerait donc pas à ceux que la migration trouvera.
   */
  async function account(
    tradingSettings: unknown = { hyperliquid: { enabled: true } },
  ): Promise<{ id: string; token: string }> {
    counter += 1;
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: `0x${counter.toString(16).padStart(8, '0').padStart(40, 'e')}`,
      username: `pairs-e2e-${counter}`,
      password: 'not-a-hash',
      tradingSettings,
      createdAt: now,
      updatedAt: now,
    });
    const id = String(insertedId);
    return { id, token: generateUserToken(process.env.JWT_USER_SECRET!, id) };
  }

  const server = () => request(app.getHttpServer());

  async function create(
    token: string,
    pair: PairDocument = PAIR,
    exchange = 'hyperliquid',
  ): Promise<PairRecord> {
    const res = await server()
      .post('/pairs')
      .set('Authorization', `Bearer ${token}`)
      .send({ exchange, pair })
      .expect(201);
    return res.body as PairRecord;
  }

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

    userModel = app.get(getModelToken(User.name));
    pairModel = app.get(getModelToken(Pair.name));
  });

  afterAll(async () => {
    const mine = await userModel
      .find({ username: /^pairs-e2e-/ })
      .select('_id')
      .lean();
    await pairModel.deleteMany({
      ownerId: { $in: mine.map((user) => String(user._id)) },
    });
    await userModel.deleteMany({ username: /^pairs-e2e-/ });
    await app.close();
  });

  describe('creating a pair', () => {
    it('stores the pair as written, in version 1, under an id the account gives', async () => {
      const { token } = await account();
      const record = await create(token);

      expect(record).toMatchObject({
        ...PAIR,
        exchange: 'hyperliquid',
        version: 1,
      });
      expect(record.id).toMatch(/^pr_[0-9a-f]{24}$/);
      expect(record.createdAt).toBe(record.storedAt);
      // L'objet vide est revenu : rien de ce que l'utilisateur a écrit n'est réécrit.
      expect(record.strategy?.settings).toEqual({});
    });

    it('stores the library provenance of a pair, its three fields and nothing more', async () => {
      const { token } = await account();
      const record = await create(token, { ...PAIR, provenance: PROVENANCE });

      expect(record.provenance).toEqual(PROVENANCE);
      // Un sous-document sans `_id` : Mongoose en ajouterait un sans
      // `_id: false`, et il partirait dans chaque réponse.
      expect((await storedPair(record.id)).provenance).toEqual(PROVENANCE);

      const listed = await server()
        .get('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect((listed.body as PairRecord[])[0].provenance).toEqual(PROVENANCE);
    });

    it('refuses a provenance that names no possible library document', async () => {
      const { token } = await account();
      const res = await server()
        .post('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({
          exchange: 'hyperliquid',
          pair: {
            ...PAIR,
            provenance: { ...PROVENANCE, version: 0, extra: 1 },
          },
        })
        .expect(400);

      expect(res.body).toMatchObject({ code: 'INVALID_PAIR' });
      expect(
        (res.body as { issues: { code: string; field: string }[] }).issues,
      ).toEqual([
        expect.objectContaining({
          code: 'UNKNOWN_FIELD',
          field: 'pair.provenance.extra',
        }),
        expect.objectContaining({
          code: 'INVALID_PROVENANCE',
          field: 'pair.provenance.version',
        }),
      ]);
    });

    it('refuses a second pair of the same name on the exchange, and shows the one already there', async () => {
      const { token } = await account();
      const first = await create(token);

      const res = await server()
        .post('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({ exchange: 'hyperliquid', pair: { ...PAIR, interval: '15' } })
        .expect(409);

      expect(res.body).toMatchObject({
        code: 'PAIR_NAME_TAKEN',
        current: { id: first.id },
      });
    });

    it('refuses an invalid pair, naming every issue', async () => {
      const { token } = await account();
      const res = await server()
        .post('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({
          exchange: 'hyperliquid',
          pair: { ...PAIR, ratio: 200, interval: '4h' },
        })
        .expect(400);

      expect(res.body).toMatchObject({ code: 'INVALID_PAIR' });
      expect(
        (res.body as { issues: { field: string }[] }).issues.map(
          (issue) => issue.field,
        ),
      ).toEqual(['pair.ratio', 'pair.interval']);
    });

    it('refuses an exchange the account does not have', async () => {
      const { token } = await account();
      const res = await server()
        .post('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({ exchange: 'binance', pair: PAIR })
        .expect(404);
      expect(res.body).toMatchObject({
        code: 'UNKNOWN_EXCHANGE',
        exchange: 'binance',
      });
    });

    it('refuses a request without a token', async () => {
      await server()
        .post('/pairs')
        .send({ exchange: 'hyperliquid', pair: PAIR })
        .expect(401);
    });
  });

  describe('replacing a pair', () => {
    it('replaces the whole pair and moves to the next version', async () => {
      const { token } = await account();
      const record = await create(token);

      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, ratio: 7 }, expectedVersion: 1 })
        .expect(200);

      expect(res.body).toMatchObject({ id: record.id, ratio: 7, version: 2 });
    });

    // La paire entière remplace la précédente : un champ facultatif absent
    // n'est pas gardé de la version d'avant.
    it('removes an optional field the new pair no longer carries', async () => {
      const { token } = await account();
      const record = await create(token);
      const bare = {
        name: PAIR.name,
        ratio: PAIR.ratio,
        interval: PAIR.interval,
      };

      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: bare, expectedVersion: 1 })
        .expect(200);

      expect(res.body).not.toHaveProperty('enabled');
      expect(res.body).not.toHaveProperty('strategy');
    });

    // Choisir une stratégie codée délie la paire : l'app renvoie la paire
    // sans provenance, et l'ancienne ne doit pas survivre à l'écriture.
    it('unlinks a pair from the library when the new pair carries no provenance', async () => {
      const { token } = await account();
      const record = await create(token, { ...PAIR, provenance: PROVENANCE });

      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: PAIR, expectedVersion: 1 })
        .expect(200);

      expect(res.body).not.toHaveProperty('provenance');
      expect(await storedPair(record.id)).not.toHaveProperty('provenance');
    });

    it('moves the provenance to the version applied', async () => {
      const { token } = await account();
      const record = await create(token, { ...PAIR, provenance: PROVENANCE });
      const applied = {
        ...PROVENANCE,
        version: 5,
        name: 'HMA 9X21, wider stop',
      };

      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, provenance: applied }, expectedVersion: 1 })
        .expect(200);

      expect((res.body as PairRecord).provenance).toEqual(applied);
      expect((await storedPair(record.id)).provenance).toEqual(applied);
    });

    it('refuses a stale version, and returns what the account holds', async () => {
      const { token } = await account();
      const record = await create(token);
      await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, ratio: 7 }, expectedVersion: 1 })
        .expect(200);

      // Un second appareil, qui avait lu la version 1.
      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, ratio: 9 }, expectedVersion: 1 })
        .expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { id: record.id, ratio: 7, version: 2 },
      });
    });

    it('lets exactly one of two simultaneous writes of the same version through', async () => {
      const { token } = await account();
      const record = await create(token);

      const write = (ratio: number) =>
        server()
          .put(`/pairs/${record.id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ pair: { ...PAIR, ratio }, expectedVersion: 1 });
      const statuses = (await Promise.all([write(7), write(9)])).map(
        (res) => res.status,
      );

      expect(statuses.sort()).toEqual([200, 409]);
      const stored = await pairModel.findOne({ pairId: record.id }).lean();
      expect(stored?.version).toBe(2);
    });

    it('answers a write on a pair deleted elsewhere with a conflict whose current is null', async () => {
      const { token } = await account();
      const record = await create(token);
      await server()
        .delete(`/pairs/${record.id}?expectedVersion=1`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: PAIR, expectedVersion: 1 })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'STALE_VERSION', current: null });
    });

    it('refuses renaming a pair onto the name of another', async () => {
      const { token } = await account();
      await create(token, { ...PAIR, name: 'BTC' });
      const eth = await create(token, { ...PAIR, name: 'ETH' });

      const res = await server()
        .put(`/pairs/${eth.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, name: 'BTC' }, expectedVersion: 1 })
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'PAIR_NAME_TAKEN',
        current: { name: 'BTC' },
      });
    });

    it('refuses a write without an expected version', async () => {
      const { token } = await account();
      const record = await create(token);
      const res = await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: PAIR })
        .expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_PAIR' });
    });
  });

  describe('deleting a pair', () => {
    it('deletes the pair at the expected version', async () => {
      const { token } = await account();
      const record = await create(token);

      await server()
        .delete(`/pairs/${record.id}?expectedVersion=1`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      const res = await server()
        .get('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body).toEqual([]);
    });

    it('refuses to delete a version that changed elsewhere', async () => {
      const { token } = await account();
      const record = await create(token);
      await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ pair: { ...PAIR, ratio: 7 }, expectedVersion: 1 })
        .expect(200);

      const res = await server()
        .delete(`/pairs/${record.id}?expectedVersion=1`)
        .set('Authorization', `Bearer ${token}`)
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { version: 2 },
      });
    });

    it.each(['', '1.0', '1abc', '0'])(
      'refuses the expected version %p',
      async (version) => {
        const { token } = await account();
        const record = await create(token);
        await server()
          .delete(`/pairs/${record.id}?expectedVersion=${version}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(400);
      },
    );
  });

  describe('one account, its own pairs', () => {
    it('neither lists, replaces nor deletes the pair of another account', async () => {
      const alice = await account();
      const bob = await account();
      const record = await create(alice.token);

      const listed = await server()
        .get('/pairs')
        .set('Authorization', `Bearer ${bob.token}`)
        .expect(200);
      expect(listed.body).toEqual([]);

      await server()
        .put(`/pairs/${record.id}`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ pair: { ...PAIR, ratio: 99 }, expectedVersion: 1 })
        .expect(409);
      await server()
        .delete(`/pairs/${record.id}?expectedVersion=1`)
        .set('Authorization', `Bearer ${bob.token}`)
        .expect(409);

      const stored = await pairModel.findOne({ pairId: record.id }).lean();
      expect(stored).toMatchObject({ ratio: 5, version: 1 });
    });

    it('allows the same pair name on two accounts', async () => {
      await create((await account()).token);
      await create((await account()).token);
    });
  });

  describe('what the bot and the app read', () => {
    it('assembles the pairs into tradingSettings for /auth/me, in the shape of before', async () => {
      const { token } = await account();
      await create(token, { ...PAIR, name: 'ETH' });
      await create(token, { ...PAIR, name: 'BTC', enabled: false });

      const res = await server()
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const me = res.body as ExternalUser;
      expect(me.tradingSettings).toEqual({
        hyperliquid: {
          enabled: true,
          pairs: [
            { ...PAIR, name: 'ETH' },
            { ...PAIR, name: 'BTC', enabled: false },
          ],
        },
      });
      expect(me).not.toHaveProperty('password');
      expect(me).not.toHaveProperty('agentKey');
    });

    it('assembles them for the bot too, on /internal/users', async () => {
      const { id, token } = await account();
      await create(token);

      const res = await server()
        .get('/internal/users')
        .set(
          'Authorization',
          `Bearer ${generateServiceToken(process.env.JWT_SERVICE_SECRET!)}`,
        )
        .expect(200);

      const user = (res.body as ExternalUser[]).find((u) => u._id === id);
      expect(user?.tradingSettings).toEqual({
        hyperliquid: { enabled: true, pairs: [PAIR] },
      });
    });
  });

  // La provenance sert l'app (`GET /pairs`) ; ni le bot ni l'ancien
  // `tradingSettings` de `/auth/me` ne la reçoivent.
  it('keeps the provenance from the bot and from /auth/me', async () => {
    const { id, token } = await account();
    await create(token, { ...PAIR, provenance: PROVENANCE });

    const bot = await server()
      .get('/internal/users')
      .set(
        'Authorization',
        `Bearer ${generateServiceToken(process.env.JWT_SERVICE_SECRET!)}`,
      )
      .expect(200);
    const user = (bot.body as ExternalUser[]).find((u) => u._id === id);
    expect(user?.tradingSettings).toEqual({
      hyperliquid: { enabled: true, pairs: [PAIR] },
    });

    const me = await server()
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((me.body as ExternalUser).tradingSettings).toEqual({
      hyperliquid: { enabled: true, pairs: [PAIR] },
    });
  });

  describe('an account not migrated yet', () => {
    const legacy = { name: 'ETH', ratio: 3, interval: '15', enabled: true };

    it('serves the pairs still in tradingSettings, so the bot never sees zero pairs', async () => {
      const { token } = await account({
        hyperliquid: { enabled: true, pairs: [legacy] },
      });
      const res = await server()
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect((res.body as ExternalUser).tradingSettings).toEqual({
        hyperliquid: { enabled: true, pairs: [legacy] },
      });
    });

    it('refuses any pair write until the migration has moved them', async () => {
      const { token } = await account({
        hyperliquid: { enabled: true, pairs: [legacy] },
      });
      const res = await server()
        .post('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({ exchange: 'hyperliquid', pair: PAIR })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'PAIRS_NOT_MIGRATED' });
    });
  });

  describe('the exchange switch', () => {
    it('writes the switch alone, leaving the pairs as they are', async () => {
      const { id, token } = await account();
      await create(token);

      const res = await server()
        .patch('/exchanges/hyperliquid')
        .set('Authorization', `Bearer ${token}`)
        .send({ enabled: false })
        .expect(200);
      expect(res.body).toEqual({ exchange: 'hyperliquid', enabled: false });

      const stored = await userModel.findById(id).lean();
      expect(stored?.tradingSettings).toEqual({
        hyperliquid: { enabled: false },
      });
      expect(await pairModel.countDocuments({ ownerId: id })).toBe(1);
    });

    it('refuses an exchange the account does not have', async () => {
      const { token } = await account();
      await server()
        .patch('/exchanges/binance')
        .set('Authorization', `Bearer ${token}`)
        .send({ enabled: true })
        .expect(404);
    });

    // `tradingSettings.<exchange>.enabled` est un chemin écrit : un point y
    // désignerait un autre champ.
    it('refuses an exchange key that would change the path written', async () => {
      const { token } = await account();
      await server()
        .patch('/exchanges/hyperliquid.pairs')
        .set('Authorization', `Bearer ${token}`)
        .send({ enabled: true })
        .expect(400);
    });
  });

  it('answers the retired bulk write with 410', async () => {
    const { token } = await account();
    const res = await server()
      .patch('/auth/strategy')
      .set('Authorization', `Bearer ${token}`)
      .send({ hyperliquid: { enabled: true, pairs: [] } })
      .expect(410);
    expect(res.body).toMatchObject({ code: 'ROUTE_RETIRED' });
  });

  describe('the migration', () => {
    const btc = { name: 'BTC', ratio: 5, enabled: true, interval: '240' };
    const eth = {
      name: 'ETH',
      ratio: 3,
      interval: '15',
      strategy: PAIR.strategy,
    };

    it('writes nothing on a dry run, then moves every pair in order with --apply', async () => {
      const { id, token } = await account({
        hyperliquid: { enabled: true, pairs: [eth, btc] },
      });
      const migration = app.get(PairsMigrationService);
      const readSettings = async () =>
        (
          (
            await server()
              .get('/auth/me')
              .set('Authorization', `Bearer ${token}`)
              .expect(200)
          ).body as ExternalUser
        ).tradingSettings;
      const before = await readSettings();
      expect(before).toEqual({
        hyperliquid: { enabled: true, pairs: [eth, btc] },
      });

      const dry = await migration.run(false);
      expect(dry.find((o) => o.plan.userId === id)?.status).toBe('planned');
      expect(await pairModel.countDocuments({ ownerId: id })).toBe(0);

      const applied = await migration.run(true);
      expect(applied.find((o) => o.plan.userId === id)?.status).toBe('applied');

      const stored = await userModel.findById(id).lean();
      expect(stored?.tradingSettings).toEqual({
        hyperliquid: { enabled: true },
      });
      const res = await server()
        .get('/pairs')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const records = res.body as PairRecord[];
      expect(records.map((r) => r.name)).toEqual(['ETH', 'BTC']);
      expect(records.every((r) => r.version === 1)).toBe(true);

      // Ce que lisent le bot et l'app n'a pas bougé, objet vide compris.
      expect(await readSettings()).toEqual(before);

      const again = await migration.run(true);
      expect(again.find((o) => o.plan.userId === id)?.status).toBe('nothing');
    });

    it('leaves a refused account exactly as it was', async () => {
      const settings = { hyperliquid: { enabled: true, pairs: [btc, btc] } };
      const { id } = await account(settings);

      const outcomes = await app.get(PairsMigrationService).run(true);
      expect(outcomes.find((o) => o.plan.userId === id)?.status).toBe(
        'refused',
      );

      const stored = await userModel.findById(id).lean();
      expect(stored?.tradingSettings).toEqual(settings);
      expect(await pairModel.countDocuments({ ownerId: id })).toBe(0);
    });

    // Une écriture glissée entre la lecture et l'écriture de la migration : la
    // transaction est annulée, aucune paire n'est insérée.
    it('writes nothing for an account changed while it was being migrated', async () => {
      const { id } = await account({
        hyperliquid: { enabled: true, pairs: [btc] },
      });
      const insertMany = pairModel.insertMany.bind(pairModel) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      const spy = jest
        .spyOn(pairModel, 'insertMany')
        .mockImplementationOnce(async (...args: unknown[]) => {
          await userModel.updateOne(
            { _id: id },
            { $set: { 'tradingSettings.hyperliquid.enabled': false } },
          );
          return (await insertMany(...args)) as never;
        });

      try {
        await expect(app.get(PairsMigrationService).run(true)).rejects.toThrow(
          'changed during the migration',
        );
      } finally {
        spy.mockRestore();
      }
      expect(await pairModel.countDocuments({ ownerId: id })).toBe(0);
      const stored = await userModel.findById(id).lean();
      expect(stored?.tradingSettings).toEqual({
        hyperliquid: { enabled: false, pairs: [btc] },
      });
    });
  });
});
