import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import type { BotDecision } from '@syldel/trading-shared-types';
import { AppModule } from './../src/app.module';
import { User } from '../src/users/user.schema';
import { BotDecisionEntry } from '../src/pairs/bot-decision.schema';
import { generateServiceToken } from './helpers/jwt.helper';

/**
 * Les décisions réelles du bot (étape 4a), de bout en bout, sur un vrai
 * `mongod` (en mémoire) : un renvoi sans doublon ne se prouve que sur l'index
 * unique lui-même, qu'un double mentirait.
 *
 * Les fichiers e2e partagent la base : ce fichier ne touche qu'à ses propres
 * comptes (`decisions-e2e-…`) et à leurs décisions.
 */
describe('Bot decisions (e2e)', () => {
  let app: INestApplication<App>;
  let userModel: Model<User>;
  let decisionModel: Model<BotDecisionEntry>;

  const T0 = 1_796_878_800_000;
  const H = 3_600_000;
  const OWNER = '7982701baeeaa6a235ae1ec7';

  let counter = 0;
  const decision = (overrides: Partial<BotDecision> = {}): BotDecision => {
    counter += 1;
    return {
      id: `bd_${counter.toString(16).padStart(24, '0')}`,
      ownerId: OWNER,
      pairId: 'pr_00112233445566778899aabb',
      pairVersion: 4,
      coin: 'xyz:BRENTOIL',
      interval: '60',
      action: 'enter',
      side: 'LONG',
      decisionCandleTime: T0,
      sentAt: T0 + H + 31_000,
      cause: { kind: 'signal', branches: [0, 2] },
      trace: {
        rule: 'rules.long.entry',
        time: T0,
        root: {
          type: 'logical',
          operator: 'OR',
          verdict: true,
          children: [],
        },
      },
      orders: [
        { oid: 101, tif: 'Alo', filledBase: '0' },
        { oid: 102, tif: 'Ioc', filledBase: '0.25' },
      ],
      filledBase: '0.25',
      fullyFilled: true,
      sharedTypesVersion: '0.54.0',
      ...overrides,
    } as BotDecision;
  };

  const token = (scope = ['decisions:write']) =>
    generateServiceToken(process.env.JWT_SERVICE_SECRET!, scope);
  const post = (body: unknown, scope?: string[]) =>
    request(app.getHttpServer())
      .post('/internal/bot-decisions')
      .set('Authorization', `Bearer ${token(scope)}`)
      .send(body as object);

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
    decisionModel = app.get(getModelToken(BotDecisionEntry.name));
  });

  afterAll(async () => {
    await decisionModel.deleteMany({ ownerId: OWNER });
    await app.close();
  });

  it('stores each decision as sent, its id as decisionId, with the time it arrived', async () => {
    const sent = decision();
    const before = Date.now();

    const res = await post({ decisions: [sent] }).expect(201);

    expect(res.body).toEqual({ stored: 1, duplicates: 0 });
    const stored = await decisionModel.collection.findOne({
      decisionId: sent.id,
    });
    const { id, ...rest } = sent;
    expect(stored).toMatchObject({ ...rest, decisionId: id });
    expect(stored).not.toHaveProperty('id');
    expect((stored!.receivedAt as Date).getTime()).toBeGreaterThanOrEqual(
      before,
    );
  });

  // Un ordre sans réponse claire (0.55.0) : `0` ou `false` affirmeraient que
  // rien n'a été rempli, un champ absent ne dirait rien.
  it('stores an unknown result as null, not as zero nor as a missing field', async () => {
    const sent = decision({
      orders: [],
      filledBase: null,
      fullyFilled: null,
    } as Partial<BotDecision>);

    await post({ decisions: [sent] }).expect(201);

    const stored = await decisionModel.collection.findOne({
      decisionId: sent.id,
    });
    expect(stored).toHaveProperty('filledBase', null);
    expect(stored).toHaveProperty('fullyFilled', null);
    expect(stored).toMatchObject({ orders: [], cause: sent.cause });
  });

  it('refuses a result that is unknown by half, or left out', async () => {
    const half = decision({ filledBase: null } as Partial<BotDecision>);
    // JSON efface une clé `undefined` : le champ n'arrive pas.
    const without = { ...decision(), filledBase: undefined };

    for (const faulty of [half, without]) {
      const res = await post({ decisions: [faulty] }).expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_BOT_DECISIONS' });
    }
  });

  // Le bot renvoie ce qui n'a pas été acquitté : une réponse perdue après une
  // écriture faite ne doit pas ranger la décision deux fois.
  it('counts a decision sent again as a duplicate, and stores the new ones of the batch', async () => {
    const first = decision();
    await post({ decisions: [first] }).expect(201);
    const second = decision({ action: 'exit', side: 'LONG' });
    const exit = {
      ...second,
      cause: { kind: 'exit-rule', decidedAt: T0 },
      trace: {
        kind: 'exit-rule',
        rule: {
          rule: 'rules.long.exit',
          time: T0,
          root: { type: 'constant', verdict: true },
        },
      },
    };

    const res = await post({ decisions: [first, exit] }).expect(201);

    expect(res.body).toEqual({ stored: 1, duplicates: 1 });
    expect(await decisionModel.countDocuments({ decisionId: first.id })).toBe(
      1,
    );
    expect(await decisionModel.countDocuments({ decisionId: exit.id })).toBe(1);
  });

  it('refuses a batch with one faulty decision whole, naming it, and stores nothing', async () => {
    const good = decision();
    const bad = decision({ side: 'BUY' as never });

    const res = await post({ decisions: [good, bad] }).expect(400);

    expect(res.body).toMatchObject({
      code: 'INVALID_BOT_DECISIONS',
      issues: [{ index: 1, field: 'side', code: 'INVALID_FIELD' }],
    });
    expect(await decisionModel.countDocuments({ decisionId: good.id })).toBe(0);
  });

  it('refuses a body that is not a batch', async () => {
    await post([decision()]).expect(400);
    await post({ decisions: [] }).expect(400);
  });

  it('refuses a token without the decisions scope, the one that reads accounts included', async () => {
    await post({ decisions: [decision()] }, ['users:read']).expect(403);
    await request(app.getHttpServer())
      .post('/internal/bot-decisions')
      .send({ decisions: [decision()] })
      .expect(401);
  });

  it('removes the decisions of an account deleted with its pairs', async () => {
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: `0x${'d'.repeat(40)}`,
      username: 'decisions-e2e-1',
      password: 'not-a-hash',
      tradingSettings: { hyperliquid: { enabled: true } },
      createdAt: now,
      updatedAt: now,
    });
    const ownerId = String(insertedId);
    await post({ decisions: [decision({ ownerId })] }).expect(201);
    expect(await decisionModel.countDocuments({ ownerId })).toBe(1);

    await request(app.getHttpServer())
      .delete(`/internal/users/by-wallet/0x${'d'.repeat(40)}`)
      .set('Authorization', `Bearer ${token(['users:write'])}`)
      .expect(200);

    expect(await decisionModel.countDocuments({ ownerId })).toBe(0);
  });
});
