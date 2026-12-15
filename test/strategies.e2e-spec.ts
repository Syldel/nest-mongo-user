import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  STRATEGY_TRACE_RETENTION_DAYS,
  type StrategyLibraryDocument,
  type StrategyLibraryRecord,
} from '@syldel/trading-shared-types';
import { AppModule } from './../src/app.module';
import { User } from '../src/users/user.schema';
import { Strategy } from '../src/strategies/strategy.schema';
import { WORKSPACE_CONNECTION } from '../src/database/workspace-connection';
import { generateServiceToken, generateUserToken } from './helpers/jwt.helper';

/**
 * La bibliothèque des stratégies, de bout en bout, sur un vrai `mongod` (en
 * mémoire) : l'écriture conditionnée sur la version, l'index unique et la
 * purge des traces ne se prouvent pas sur un double.
 *
 * Les fichiers e2e partagent le `mongod` : ce fichier ne touche qu'à ses
 * propres comptes (`strategies-e2e-…`) et à leurs documents.
 */
describe('Strategy library (e2e)', () => {
  let app: INestApplication<App>;
  let userModel: Model<User>;
  let strategyModel: Model<Strategy>;

  let counter = 0;
  const nextId = () => `st_e2e-${Date.now()}-${(counter += 1)}`;

  function documentOf(
    overrides: Partial<StrategyLibraryDocument> = {},
  ): StrategyLibraryDocument {
    return {
      id: nextId(),
      name: 'Basic HMA 9X21',
      block: {
        exitBehavior: 'STRATEGY_SIGNAL',
        // Un objet vide : Mongoose le retirerait sans `minimize: false`.
        long: { signals: { enabled: true, entry: {} as never } },
      },
      createdAt: 1_795_000_000_000,
      updatedAt: 1_795_000_100_000,
      schemaVersion: 2,
      ...overrides,
    };
  }

  /** Un compte réel : la suppression d'un compte doit retirer sa bibliothèque. */
  async function account(): Promise<{
    id: string;
    token: string;
    wallet: string;
  }> {
    counter += 1;
    const wallet = `0x${counter.toString(16).padStart(8, '0').padStart(40, 'd')}`;
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: wallet,
      username: `strategies-e2e-${counter}`,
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

  const put = (token: string, id: string, body: unknown) =>
    server()
      .put(`/strategies/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  const del = (token: string, id: string, expectedVersion: unknown) =>
    server()
      .delete(`/strategies/${id}?expectedVersion=${String(expectedVersion)}`)
      .set('Authorization', `Bearer ${token}`);

  const list = async (token: string) =>
    (
      await server()
        .get('/strategies')
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as StrategyLibraryRecord[];

  async function store(
    token: string,
    document = documentOf(),
  ): Promise<StrategyLibraryRecord> {
    const res = await put(token, document.id, {
      document,
      expectedVersion: 0,
    }).expect(200);
    return res.body as StrategyLibraryRecord;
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
    strategyModel = app.get(getModelToken(Strategy.name, WORKSPACE_CONNECTION));
  });

  afterAll(async () => {
    const mine = await userModel
      .find({ username: /^strategies-e2e-/ })
      .select('_id')
      .lean();
    await strategyModel.deleteMany({
      ownerId: { $in: mine.map((user) => String(user._id)) },
    });
    await userModel.deleteMany({ username: /^strategies-e2e-/ });
    await app.close();
  });

  describe('its own database', () => {
    // Le module s'organise comme un service à venir : sa base n'est pas celle des comptes.
    it('stores the library in the workspace database, apart from the accounts', async () => {
      const { token } = await account();
      await store(token);

      const workspace = app.get<Connection>(
        getConnectionToken(WORKSPACE_CONNECTION),
      );
      const accounts = app.get<Connection>(getConnectionToken());
      expect(workspace.db!.databaseName).toBe('workspace-test');
      expect(accounts.db!.databaseName).toBe('nest-mongo-user-test');
      const accountCollections = await accounts.db!.listCollections().toArray();
      expect(accountCollections.map((c) => c.name)).not.toContain('strategies');
    });
  });

  describe('a first write', () => {
    it('stores the document as written, in version 1, alive', async () => {
      const { token } = await account();
      const document = documentOf({ description: 'Trend following' });

      const record = await store(token, document);

      expect(record).toEqual({
        ...document,
        version: 1,
        storedAt: expect.any(String) as string,
        deletedAt: null,
      });
      // L'objet vide est revenu : rien de ce que l'utilisateur a écrit n'est réécrit.
      expect(record.block.long?.signals?.entry).toEqual({});
    });

    // Deux appareils qui créent le même `id` ne s'écrasent pas.
    it('refuses a creation of an id already stored, and returns what the account holds', async () => {
      const { token } = await account();
      const first = await store(token);

      const res = await put(token, first.id, {
        document: { ...documentOf({ id: first.id }), name: 'Other device' },
        expectedVersion: 0,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { id: first.id, name: 'Basic HMA 9X21', version: 1 },
      });
    });

    it('lets exactly one of two simultaneous creations of the same id through', async () => {
      const { token } = await account();
      const document = documentOf();

      const results = await Promise.all([
        put(token, document.id, { document, expectedVersion: 0 }),
        put(token, document.id, { document, expectedVersion: 0 }),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      expect(await list(token)).toHaveLength(1);
    });

    it('refuses an invalid document, naming every issue under document.', async () => {
      const { token } = await account();
      const document = documentOf();

      const res = await put(token, document.id, {
        document: { ...document, name: '', schemaVersion: 1 },
        expectedVersion: 0,
      }).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_STRATEGY_DOCUMENT',
        issues: [
          { code: 'INVALID_NAME', field: 'document.name' },
          { code: 'INVALID_SCHEMA_VERSION', field: 'document.schemaVersion' },
        ],
      });
    });

    it('refuses a document sent to the address of another id', async () => {
      const { token } = await account();

      const res = await put(token, 'st_elsewhere', {
        document: documentOf(),
        expectedVersion: 0,
      }).expect(400);

      expect(res.body).toMatchObject({
        issues: [{ code: 'ID_MISMATCH', field: 'document.id' }],
      });
      expect(await list(token)).toEqual([]);
    });

    it('refuses a request without a token', async () => {
      const document = documentOf();
      await server()
        .put(`/strategies/${document.id}`)
        .send({ document, expectedVersion: 0 })
        .expect(401);
    });
  });

  describe('replacing a document', () => {
    it('replaces the whole document and moves to the next version', async () => {
      const { token } = await account();
      const stored = await store(
        token,
        documentOf({ description: 'First idea' }),
      );

      // Le document de l'app n'a plus de description.
      const rest = documentOf({ id: stored.id });
      const res = await put(token, stored.id, {
        document: { ...rest, name: 'HMA 9X21, tighter stop' },
        expectedVersion: 1,
      }).expect(200);

      expect(res.body).toMatchObject({
        name: 'HMA 9X21, tighter stop',
        version: 2,
      });
      // Retirée dans l'app, la description est retirée ici, pas conservée.
      expect(res.body).not.toHaveProperty('description');
    });

    it('refuses a stale version, and returns what the account holds', async () => {
      const { token } = await account();
      const stored = await store(token);
      await put(token, stored.id, {
        document: { ...documentOf({ id: stored.id }), name: 'Phone edit' },
        expectedVersion: 1,
      }).expect(200);

      const res = await put(token, stored.id, {
        document: { ...documentOf({ id: stored.id }), name: 'PC edit' },
        expectedVersion: 1,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { name: 'Phone edit', version: 2 },
      });
    });

    it('lets exactly one of two simultaneous writes of the same version through', async () => {
      const { token } = await account();
      const stored = await store(token);
      const document = documentOf({ id: stored.id });

      const results = await Promise.all([
        put(token, stored.id, { document, expectedVersion: 1 }),
        put(token, stored.id, { document, expectedVersion: 1 }),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    });
  });

  describe('deleting a document', () => {
    it('marks the document instead of erasing it: content kept, dated, next version', async () => {
      const { token } = await account();
      const stored = await store(token);

      const res = await del(token, stored.id, 1).expect(200);

      expect(res.body).toMatchObject({
        id: stored.id,
        name: stored.name,
        block: stored.block,
        version: 2,
      });
      expect(
        Date.parse((res.body as StrategyLibraryRecord).deletedAt!),
      ).not.toBeNaN();
      // L'autre appareil l'apprend en lisant la liste.
      expect(await list(token)).toEqual([res.body]);
    });

    // Une suppression rejouée après une coupure ne fait pas monter la version.
    it('returns a trace deleted again at its version unchanged', async () => {
      const { token } = await account();
      const stored = await store(token);
      const trace = (await del(token, stored.id, 1).expect(200))
        .body as StrategyLibraryRecord;

      const again = await del(token, stored.id, 2).expect(200);

      expect(again.body).toEqual(trace);
    });

    it('refuses to delete a version that changed elsewhere', async () => {
      const { token } = await account();
      const stored = await store(token);
      await put(token, stored.id, {
        document: documentOf({ id: stored.id }),
        expectedVersion: 1,
      }).expect(200);

      const res = await del(token, stored.id, 1).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { version: 2, deletedAt: null },
      });
    });

    it('answers a deletion of an id the account never stored with a conflict whose current is null', async () => {
      const { token } = await account();

      const res = await del(token, 'st_never-stored', 1).expect(409);

      expect(res.body).toMatchObject({ code: 'STALE_VERSION', current: null });
    });

    it.each([
      ['version 0', 0],
      ['a version with letters', '3abc'],
      ['no version', ''],
    ])('refuses a deletion at %s', async (_label, version) => {
      const { token } = await account();
      const stored = await store(token);

      const res = await del(token, stored.id, version).expect(400);

      expect(res.body).toMatchObject({
        issues: [{ code: 'INVALID_EXPECTED_VERSION' }],
      });
    });

    it('brings a trace back to life when written at its version', async () => {
      const { token } = await account();
      const stored = await store(token);
      await del(token, stored.id, 1).expect(200);

      const res = await put(token, stored.id, {
        document: documentOf({ id: stored.id }),
        expectedVersion: 2,
      }).expect(200);

      expect(res.body).toMatchObject({ version: 3, deletedAt: null });
    });

    // L'appareil qui écrit sur un document supprimé ailleurs l'apprend, au lieu de le recréer.
    it('refuses a write at the version before the deletion, returning the trace', async () => {
      const { token } = await account();
      const stored = await store(token);
      await del(token, stored.id, 1).expect(200);

      const res = await put(token, stored.id, {
        document: documentOf({ id: stored.id }),
        expectedVersion: 1,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { version: 2, deletedAt: expect.any(String) as string },
      });
    });
  });

  describe('the purge of deletion traces', () => {
    it('declares a TTL index on deletedAt for the agreed retention', async () => {
      const indexes = await strategyModel.collection.indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({
          name: 'trace_purge',
          key: { deletedAt: 1 },
          expireAfterSeconds: STRATEGY_TRACE_RETENTION_DAYS * 24 * 60 * 60,
        }),
      );
    });

    // Ce que l'index promet se mesure plutôt que de se lire : MongoDB efface une
    // trace échue et laisse un document vivant (`deletedAt: null`). La tâche TTL
    // passe toutes les 60 s par défaut ; on la règle à 1 s sur ce `mongod` jetable,
    // mais le sommeil déjà commencé court encore, d'où l'attente longue.
    it('purges an expired trace and never a live document', async () => {
      const { id: owner } = await account();
      const admin = strategyModel.db.db!.admin();
      await admin.command({ setParameter: 1, ttlMonitorSleepSecs: 1 });

      const long = STRATEGY_TRACE_RETENTION_DAYS + 1;
      const base = {
        ownerId: owner,
        name: 'TTL probe',
        block: {},
        createdAt: 0,
        updatedAt: 0,
        schemaVersion: 2,
        version: 2,
        storedAt: new Date(),
      };
      await strategyModel.collection.insertMany([
        {
          ...base,
          strategyId: 'st_expired-trace',
          deletedAt: new Date(Date.now() - long * 24 * 60 * 60 * 1000),
        },
        {
          ...base,
          strategyId: 'st_recent-trace',
          deletedAt: new Date(),
        },
        { ...base, strategyId: 'st_alive', deletedAt: null },
      ]);

      const started = Date.now();
      while (
        (await strategyModel.countDocuments({
          ownerId: owner,
          strategyId: 'st_expired-trace',
        })) > 0
      ) {
        if (Date.now() - started > 75_000) {
          throw new Error(
            'The TTL monitor did not purge the expired trace within 75 s.',
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      const left = await strategyModel
        .find({ ownerId: owner })
        .select('strategyId')
        .lean();
      expect(left.map((doc) => doc.strategyId).sort()).toEqual([
        'st_alive',
        'st_recent-trace',
      ]);
    }, 90_000);
  });

  describe('one account, its own library', () => {
    it('neither lists, writes nor deletes the document of another account', async () => {
      const owner = await account();
      const other = await account();
      const stored = await store(owner.token);

      expect(await list(other.token)).toEqual([]);
      // Pour l'autre compte, cet `id` n'existe pas : écrire ou supprimer à sa version est refusé.
      await put(other.token, stored.id, {
        document: documentOf({ id: stored.id }),
        expectedVersion: 1,
      }).expect(409);
      await del(other.token, stored.id, 1).expect(409);

      expect(await list(owner.token)).toEqual([stored]);
    });

    it('allows the same id on two accounts', async () => {
      const first = await account();
      const second = await account();
      const document = documentOf();

      await store(first.token, document);
      await store(second.token, document);
    });
  });

  describe('deleting an account', () => {
    it('removes its whole library, traces included', async () => {
      const { id, token, wallet } = await account();
      await store(token);
      const deleted = await store(token);
      await del(token, deleted.id, 1).expect(200);
      expect(await list(token)).toHaveLength(2);

      await server()
        .delete(`/internal/users/by-wallet/${wallet}`)
        .set(
          'Authorization',
          `Bearer ${generateServiceToken(process.env.JWT_SERVICE_SECRET!, ['users:write'])}`,
        )
        .expect(200);

      expect(await strategyModel.countDocuments({ ownerId: id })).toBe(0);
    });
  });
});
