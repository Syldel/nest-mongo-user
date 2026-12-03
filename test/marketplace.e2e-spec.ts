import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  PUBLISHED_STRATEGY_ID_PATTERN,
  type MarketplacePublish,
  type PublishedStrategy,
  type StrategyLibraryConflict,
  type StrategyLibraryDocument,
  type StrategyLibraryRecord,
} from '@syldel/trading-shared-types';
import { AppModule } from '../src/app.module';
import { User } from '../src/users/user.schema';
import { STRATEGIES_CONNECTION } from '../src/strategies/strategy.schema';
import { PublishedStrategyVersion } from '../src/strategies/published-strategy.schema';
import { generateServiceToken, generateUserToken } from './helpers/jwt.helper';

/**
 * La marketplace (étape 5e) de bout en bout, sur un vrai `mongod` (en
 * mémoire) : la copie de ce que le compte range, les index uniques qui
 * départagent deux publications simultanées et le droit relu en base ne se
 * prouvent pas sur un double.
 *
 * Les fichiers e2e partagent la base : ce fichier ne touche qu'à ses propres
 * comptes (`market-e2e-…`), à leurs documents et à leurs publications.
 */
describe('Marketplace (e2e)', () => {
  let app: INestApplication<App>;
  let userModel: Model<User>;
  let publishedModel: Model<PublishedStrategyVersion>;

  let counter = 0;
  const nextId = () => `st_market-${Date.now()}-${(counter += 1)}`;

  function documentOf(
    overrides: Partial<StrategyLibraryDocument> = {},
  ): StrategyLibraryDocument {
    return {
      id: nextId(),
      name: 'Basic HMA 9X21',
      block: {
        exitBehavior: 'STRATEGY_SIGNAL',
        long: { signals: { enabled: true, entry: {} as never } },
      },
      createdAt: 1_795_000_000_000,
      updatedAt: 1_795_000_100_000,
      schemaVersion: 2,
      ...overrides,
    };
  }

  /**
   * Un compte réel, rôles rangés tels quels. Le jeton porte le nom
   * `testuser` (`generateUserToken`), différent de celui que la base range :
   * c'est ce qui montre d'où vient l'auteur.
   */
  async function account(roles: string[] = []): Promise<{
    id: string;
    token: string;
    wallet: string;
    username: string;
  }> {
    counter += 1;
    const wallet = `0x${counter.toString(16).padStart(40, 'c')}`;
    const username = `market-e2e-${counter}`;
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: wallet,
      username,
      password: 'not-a-hash',
      tradingSettings: {},
      roles,
      createdAt: now,
      updatedAt: now,
    });
    const id = String(insertedId);
    return {
      id,
      wallet,
      username,
      token: generateUserToken(process.env.JWT_USER_SECRET!, id),
    };
  }
  const admin = () => account(['admin']);

  const server = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function store(
    token: string,
    document = documentOf(),
    expectedVersion = 0,
  ): Promise<StrategyLibraryRecord> {
    const res = await server()
      .put(`/strategies/${document.id}`)
      .set(auth(token))
      .send({ document, expectedVersion })
      .expect(200);
    return res.body as StrategyLibraryRecord;
  }

  const publish = (token: string, body: Partial<MarketplacePublish> | object) =>
    server().post('/marketplace').set(auth(token)).send(body);

  const publishOf = (
    record: StrategyLibraryRecord,
    description = 'Long when the HMA 9 crosses above the HMA 21.',
  ): MarketplacePublish => ({
    strategyId: record.id,
    version: record.version,
    description,
  });

  const unpublish = (token: string, publishedId: string) =>
    server().delete(`/marketplace/${publishedId}`).set(auth(token));

  const marketplace = async (token: string) =>
    (await server().get('/marketplace').set(auth(token)).expect(200))
      .body as PublishedStrategy[];

  const listed = async (token: string, publishedId: string) =>
    (await marketplace(token)).filter(
      (entry) => entry.publishedId === publishedId,
    );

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
    publishedModel = app.get(
      getModelToken(PublishedStrategyVersion.name, STRATEGIES_CONNECTION),
    );
  });

  afterAll(async () => {
    const mine = await userModel
      .find({ username: /^market-e2e-/ })
      .select('_id')
      .lean();
    const ids = mine.map((user) => String(user._id));
    await publishedModel.deleteMany({ authorId: { $in: ids } });
    await app
      .get<Model<unknown>>(getModelToken('Strategy', STRATEGIES_CONNECTION))
      .deleteMany({ ownerId: { $in: ids } });
    await userModel.deleteMany({ username: /^market-e2e-/ });
    await app.close();
  });

  describe('publishing', () => {
    it('publishes the content the account stores, under the name the database holds', async () => {
      const author = await admin();
      const record = await store(author.token);

      const res = await publish(author.token, publishOf(record)).expect(201);

      const published = res.body as PublishedStrategy;
      expect(published.publishedId).toMatch(PUBLISHED_STRATEGY_ID_PATTERN);
      expect(published).toMatchObject({
        version: 1,
        name: record.name,
        description: 'Long when the HMA 9 crosses above the HMA 21.',
        block: record.block,
        schemaVersion: 2,
        // Le jeton dit `testuser` : l'auteur vient de la base.
        author: author.username,
        unpublishedAt: null,
        source: { strategyId: record.id, version: 1 },
      });
      expect(await listed(author.token, published.publishedId)).toEqual([
        published,
      ]);
    });

    it('refuses a body that carries content, naming the field', async () => {
      const author = await admin();
      const record = await store(author.token);

      const res = await publish(author.token, {
        ...publishOf(record),
        block: { exitBehavior: 'NEVER' },
      }).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_PUBLISH_REQUEST',
        issues: [{ code: 'UNKNOWN_FIELD', field: 'block' }],
      });
    });

    it('refuses a strategy without a description', async () => {
      const author = await admin();
      const record = await store(author.token);

      const res = await publish(author.token, {
        strategyId: record.id,
        version: record.version,
      }).expect(400);

      expect(res.body).toMatchObject({
        code: 'INVALID_PUBLISH_REQUEST',
        issues: [{ code: 'INVALID_DESCRIPTION', field: 'description' }],
      });
    });

    // La version lue par l'app n'est plus celle du compte : publier
    // l'ancienne ou la nouvelle serait choisir à sa place.
    it('refuses a version the account no longer holds, returning what it holds', async () => {
      const author = await admin();
      const first = await store(author.token);
      const second = await store(
        author.token,
        { ...documentOf({ id: first.id }), name: 'Renamed' },
        1,
      );

      const res = await publish(author.token, publishOf(first)).expect(409);

      const body = res.body as StrategyLibraryConflict;
      expect(body.code).toBe('STALE_VERSION');
      expect(body.current).toMatchObject({ version: second.version });
      expect(body.message).toBe(
        'Nothing published: the strategy changed since version 1, the account holds version 2. Review it before publishing.',
      );
    });

    // Mesuré sur le service de développement le 2026-12-02 : ce cas répondait
    // « The strategy changed elsewhere », un faux diagnostic.
    it('says so when the requested version never existed', async () => {
      const author = await admin();
      const record = await store(author.token);

      const res = await publish(author.token, {
        ...publishOf(record),
        version: 2,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        message:
          'Nothing published: the account never held version 2 of this strategy, it holds version 1.',
        current: { version: 1 },
      });
    });

    it('refuses a deleted document', async () => {
      const author = await admin();
      const record = await store(author.token);
      const trace = (
        await server()
          .delete(`/strategies/${record.id}?expectedVersion=1`)
          .set(auth(author.token))
          .expect(200)
      ).body as StrategyLibraryRecord;

      const res = await publish(author.token, publishOf(trace)).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        message:
          'Nothing published: the strategy was deleted from your library (its trace is version 2).',
        current: { deletedAt: trace.deletedAt },
      });
    });

    it('refuses a document of another account as one it does not hold', async () => {
      const owner = await account();
      const record = await store(owner.token);
      const author = await admin();

      const res = await publish(author.token, publishOf(record)).expect(409);

      expect(res.body).toEqual(
        expect.objectContaining({
          code: 'STALE_VERSION',
          message:
            'Nothing published: your library on the account holds no strategy under this id.',
          current: null,
        }),
      );
      expect(
        await publishedModel.countDocuments({ sourceStrategyId: record.id }),
      ).toBe(0);
    });

    it('refuses an account without the permission, and publishes nothing', async () => {
      const user = await account();
      const record = await store(user.token);

      const res = await publish(user.token, publishOf(record)).expect(403);

      expect(res.body).toMatchObject({
        code: 'PERMISSION_REQUIRED',
        permission: 'strategy:publish',
      });
      expect(await publishedModel.countDocuments({ authorId: user.id })).toBe(
        0,
      );
    });

    // Une publication rejouée après une coupure ne fait pas monter le compteur.
    it('returns the version already published when the same one is sent again', async () => {
      const author = await admin();
      const record = await store(author.token);
      const first = (await publish(author.token, publishOf(record)).expect(201))
        .body as PublishedStrategy;

      const again = await publish(author.token, publishOf(record)).expect(200);

      expect(again.body).toEqual(first);
      expect(
        await publishedModel.countDocuments({ publishedId: first.publishedId }),
      ).toBe(1);
    });

    /**
     * Deux publications du même document au même instant. Un `Promise.all` de
     * deux requêtes ne les fait pas se croiser ici — mesuré le 2026-12-02 : le
     * test passait encore sans l'index unique qui les départage. La course est
     * donc **provoquée** : une version concurrente est insérée juste avant
     * l'insertion du service, sur le vrai modèle et le vrai index.
     */
    async function racedBy(competitor: Partial<PublishedStrategyVersion>) {
      const author = await admin();
      const record = await store(author.token);
      const create = publishedModel.create.bind(publishedModel) as unknown as (
        doc: PublishedStrategyVersion,
      ) => Promise<unknown>;
      const spy = jest
        .spyOn(publishedModel, 'create')
        .mockImplementationOnce((async (doc: PublishedStrategyVersion) => {
          await publishedModel.collection.insertOne({
            ...doc,
            publishedId: 'pub_00000000-0000-4000-8000-00000000c0de',
            ...competitor,
          });
          return create(doc);
        }) as never);
      try {
        const res = await publish(author.token, publishOf(record));
        return { res, record };
      } finally {
        spy.mockRestore();
      }
    }

    it('returns the competing version when it published the same content', async () => {
      const { res, record } = await racedBy({});

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        publishedId: 'pub_00000000-0000-4000-8000-00000000c0de',
        version: 1,
        source: { strategyId: record.id, version: 1 },
      });
      expect(
        await publishedModel.countDocuments({ sourceStrategyId: record.id }),
      ).toBe(1);
      await publishedModel.deleteMany({ sourceStrategyId: record.id });
    });

    it('refuses with PUBLISH_CONFLICT when the competing version copied other content', async () => {
      const { res, record } = await racedBy({ sourceVersion: 99 });

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'PUBLISH_CONFLICT' });
      // Rien n'a été publié par cette requête : seule la concurrente reste.
      expect(
        await publishedModel.find({ sourceStrategyId: record.id }).lean(),
      ).toEqual([expect.objectContaining({ sourceVersion: 99 })]);
      await publishedModel.deleteMany({ sourceStrategyId: record.id });
    });
  });

  describe('a new version of a published document', () => {
    it('adds a version to the same listing, which shows only the latest', async () => {
      const author = await admin();
      const record = await store(author.token);
      const v1 = (await publish(author.token, publishOf(record)).expect(201))
        .body as PublishedStrategy;
      const edited = await store(
        author.token,
        { ...documentOf({ id: record.id }), name: 'Basic HMA 9X21, v2' },
        1,
      );

      const v2 = (await publish(author.token, publishOf(edited)).expect(201))
        .body as PublishedStrategy;

      expect(v2).toMatchObject({
        publishedId: v1.publishedId,
        version: 2,
        name: 'Basic HMA 9X21, v2',
        source: { strategyId: record.id, version: 2 },
      });
      expect(await listed(author.token, v1.publishedId)).toEqual([v2]);
    });

    // L'auteur édite son document sans toucher à ce qui est publié.
    it('leaves the published version frozen while the document changes', async () => {
      const author = await admin();
      const record = await store(author.token);
      const published = (
        await publish(author.token, publishOf(record)).expect(201)
      ).body as PublishedStrategy;

      await store(
        author.token,
        {
          ...documentOf({ id: record.id }),
          name: 'Draft',
          block: { exitBehavior: 'NEVER' },
        },
        1,
      );

      expect(await listed(author.token, published.publishedId)).toEqual([
        published,
      ]);
    });
  });

  describe('reading the marketplace', () => {
    it('shows another account the listing, without the source document', async () => {
      const author = await admin();
      const record = await store(author.token);
      const published = (
        await publish(author.token, publishOf(record)).expect(201)
      ).body as PublishedStrategy;
      const reader = await account();

      const [seen] = await listed(reader.token, published.publishedId);

      expect(seen).toBeDefined();
      expect(seen).not.toHaveProperty('source');
      expect(JSON.stringify(seen)).not.toContain(author.id);
      expect(JSON.stringify(seen)).not.toContain(record.id);
    });

    it('refuses a request without a token', async () => {
      await server().get('/marketplace').expect(401);
    });
  });

  describe('unpublishing', () => {
    it('withdraws the listing without erasing it, and answers the same when asked again', async () => {
      const author = await admin();
      const record = await store(author.token);
      const published = (
        await publish(author.token, publishOf(record)).expect(201)
      ).body as PublishedStrategy;

      const withdrawn = (
        await unpublish(author.token, published.publishedId).expect(200)
      ).body as PublishedStrategy;

      expect(withdrawn.unpublishedAt).not.toBeNull();
      expect(await listed(author.token, published.publishedId)).toEqual([]);
      expect(
        await publishedModel.countDocuments({
          publishedId: published.publishedId,
        }),
      ).toBe(1);

      const again = await unpublish(author.token, published.publishedId).expect(
        200,
      );
      expect(again.body).toEqual(withdrawn);
    });

    it('reactivates the listing with a new version when published again', async () => {
      const author = await admin();
      const record = await store(author.token);
      const v1 = (await publish(author.token, publishOf(record)).expect(201))
        .body as PublishedStrategy;
      await unpublish(author.token, v1.publishedId).expect(200);

      const res = await publish(author.token, publishOf(record)).expect(201);

      expect(res.body).toMatchObject({
        publishedId: v1.publishedId,
        version: 2,
        unpublishedAt: null,
      });
      expect(await listed(author.token, v1.publishedId)).toHaveLength(1);
    });

    it('refuses an account without the permission, and leaves the listing published', async () => {
      const author = await admin();
      const record = await store(author.token);
      const published = (
        await publish(author.token, publishOf(record)).expect(201)
      ).body as PublishedStrategy;
      const user = await account();

      const res = await unpublish(user.token, published.publishedId).expect(
        403,
      );

      expect(res.body).toMatchObject({
        code: 'PERMISSION_REQUIRED',
        permission: 'strategy:unpublish',
      });
      expect(await listed(user.token, published.publishedId)).toHaveLength(1);
    });

    it.each([
      ['an unknown listing', 'pub_00000000-0000-4000-8000-000000000000'],
      ['a malformed id', 'not-a-published-id'],
    ])('answers 404 for %s', async (_label, publishedId) => {
      const author = await admin();

      const res = await unpublish(author.token, publishedId).expect(404);

      expect(res.body).toEqual({
        code: 'UNKNOWN_PUBLISHED_STRATEGY',
        message: `The marketplace has no strategy published under "${publishedId}".`,
        publishedId,
      });
    });

    it('logs who withdrew the listing, by the name the database holds', async () => {
      const log = jest.spyOn(Logger.prototype, 'log');
      const author = await admin();
      const record = await store(author.token);
      const published = (
        await publish(author.token, publishOf(record)).expect(201)
      ).body as PublishedStrategy;

      await unpublish(author.token, published.publishedId).expect(200);

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining(
          `Strategy unpublished: ${published.publishedId} "Basic HMA 9X21" by ${author.username}, withdrawn by account ${author.username} (${author.id})`,
        ),
      );
      log.mockRestore();
    });
  });

  describe('a copy imported from the marketplace', () => {
    const forkedFrom = {
      publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
      version: 2,
      name: 'Basic HMA 9X21',
      author: 'rabby_01',
    };

    const write = (
      token: string,
      document: StrategyLibraryDocument,
      expectedVersion: number,
    ) =>
      server()
        .put(`/strategies/${document.id}`)
        .set(auth(token))
        .send({ document, expectedVersion });

    /** Ce que le compte range pour ce document, relu par la liste. */
    const stored = async (token: string, id: string) =>
      (
        (await server().get('/strategies').set(auth(token)).expect(200))
          .body as StrategyLibraryRecord[]
      ).find((record) => record.id === id);

    it('records the published version a copy comes from', async () => {
      const user = await account();
      const copy = await store(user.token, documentOf({ forkedFrom }));

      expect(copy.forkedFrom).toEqual(forkedFrom);
    });

    // Une app qui ne connaît pas le champ le perdait à chaque édition
    // (mesuré le 2026-12-02) : l'origine est immuable depuis le contrat 0.46.0.
    it('keeps the origin when a write omits it', async () => {
      const user = await account();
      const copy = await store(user.token, documentOf({ forkedFrom }));

      const renamed = await store(
        user.token,
        documentOf({ id: copy.id, name: 'Basic HMA 9X21, renamed' }),
        1,
      );

      expect(renamed).toMatchObject({
        version: 2,
        name: 'Basic HMA 9X21, renamed',
        forkedFrom,
      });
    });

    it('accepts a write that sends the same origin, whatever the order of its keys', async () => {
      const user = await account();
      const copy = await store(user.token, documentOf({ forkedFrom }));
      const { author, name, version, publishedId } = forkedFrom;

      const rewritten = await store(
        user.token,
        documentOf({
          id: copy.id,
          forkedFrom: { author, name, version, publishedId },
        }),
        1,
      );

      expect(rewritten).toMatchObject({ version: 2, forkedFrom });
    });

    it.each([
      ['publishedId', 'pub_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'],
      ['version', 3],
      ['name', 'Basic HMA 9X21 v3'],
      ['author', 'someone_else'],
    ])(
      'refuses to change the %s of the origin, and writes nothing',
      async (field, value) => {
        const user = await account();
        const copy = await store(user.token, documentOf({ forkedFrom }));

        const res = await write(
          user.token,
          documentOf({
            id: copy.id,
            name: 'Never stored',
            forkedFrom: { ...forkedFrom, [field]: value },
          }),
          1,
        ).expect(400);

        expect(res.body).toMatchObject({
          code: 'INVALID_STRATEGY_DOCUMENT',
          issues: [
            { code: 'FORKED_FROM_IMMUTABLE', field: 'document.forkedFrom' },
          ],
        });
        // Le refus nomme l'origine rangée, celle que l'app doit renvoyer.
        expect(JSON.stringify(res.body)).toContain(forkedFrom.publishedId);
        expect(await stored(user.token, copy.id)).toMatchObject({
          version: 1,
          name: 'Basic HMA 9X21',
          forkedFrom,
        });
      },
    );

    it('refuses an origin added to a document stored without one', async () => {
      const user = await account();
      const original = await store(user.token);

      const res = await write(
        user.token,
        documentOf({ id: original.id, forkedFrom }),
        1,
      ).expect(400);

      expect(res.body).toMatchObject({
        issues: [
          { code: 'FORKED_FROM_IMMUTABLE', field: 'document.forkedFrom' },
        ],
      });
      const after = await stored(user.token, original.id);
      expect(after).toMatchObject({ version: 1 });
      expect(after).not.toHaveProperty('forkedFrom');
    });

    // Une écriture à une version dépassée est d'abord un conflit : l'app relit,
    // et la relecture lui rend l'origine rangée.
    it('answers a stale write with a conflict, even when its origin differs', async () => {
      const user = await account();
      const copy = await store(user.token, documentOf({ forkedFrom }));
      await store(user.token, documentOf({ id: copy.id }), 1);

      const res = await write(
        user.token,
        documentOf({
          id: copy.id,
          forkedFrom: { ...forkedFrom, version: 3 },
        }),
        1,
      ).expect(409);

      expect(res.body).toMatchObject({
        code: 'STALE_VERSION',
        current: { version: 2, forkedFrom },
      });
    });

    it('keeps the origin when a deleted copy is written back to life', async () => {
      const user = await account();
      const copy = await store(user.token, documentOf({ forkedFrom }));
      await server()
        .delete(`/strategies/${copy.id}?expectedVersion=1`)
        .set(auth(user.token))
        .expect(200);

      const revived = await store(user.token, documentOf({ id: copy.id }), 2);

      expect(revived).toMatchObject({
        version: 3,
        deletedAt: null,
        forkedFrom,
      });
    });

    it('refuses an origin that does not name a published version', async () => {
      const user = await account();
      const document = documentOf({
        forkedFrom: {
          publishedId: 'st_not-a-listing',
          version: 1,
          name: 'x',
          author: 'y',
        },
      });

      const res = await server()
        .put(`/strategies/${document.id}`)
        .set(auth(user.token))
        .send({ document, expectedVersion: 0 })
        .expect(400);

      expect(res.body).toMatchObject({
        issues: [{ code: 'INVALID_FORKED_FROM', field: 'document.forkedFrom' }],
      });
    });
  });

  it('removes the publications of a deleted account', async () => {
    const author = await admin();
    const record = await store(author.token);
    const published = (
      await publish(author.token, publishOf(record)).expect(201)
    ).body as PublishedStrategy;

    await server()
      .delete(`/internal/users/by-wallet/${author.wallet}`)
      .set(
        auth(
          generateServiceToken(process.env.JWT_SERVICE_SECRET!, [
            'users:write',
          ]),
        ),
      )
      .expect(200);

    expect(
      await publishedModel.countDocuments({
        publishedId: published.publishedId,
      }),
    ).toBe(0);
  });
});
