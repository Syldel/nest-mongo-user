import {
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import { isValidObjectId, Model, type UpdateQuery } from 'mongoose';
import {
  checkExchangeKey,
  checkExchangeSwitch,
  checkExpectedVersion,
  checkPairCreate,
  checkPairWrite,
  MAX_PAIRS_PER_ACCOUNT,
  type ExchangeSwitchState,
  type IExchange,
  type PairCreate,
  type PairDocument,
  type PairRecord,
  type PairWrite,
} from '@syldel/trading-shared-types';
import { User } from '../users/user.schema';
import { Pair } from './pair.schema';
import {
  invalidPair,
  pairNameTaken,
  pairsFull,
  pairsNotMigrated,
  staleVersion,
  unknownExchange,
} from './pair-errors';
import {
  assembleTradingSettings,
  isPlainObject,
  legacyPairCount,
  toPairRecord,
} from './trading-settings-assembly';

/** Un utilisateur tel que le rendent `/auth/me` et `/internal/users`. */
export type AccountView = Record<string, unknown> & {
  tradingSettings: Record<string, IExchange>;
};

/**
 * Les paires du compte, écrites **une par une** et conditionnées sur leur
 * version (étape 5a). Le contrat, ses routes et ses refus :
 * `@syldel/trading-shared-types`, `exchange-pairs.ts`.
 *
 * Chaque écriture est **une seule opération Mongo** conditionnée sur
 * (`ownerId`, `pairId`, `version`) : deux appareils qui écrivent la même
 * version ne peuvent pas réussir tous les deux, sans verrou ni transaction.
 * Le nom unique par exchange est tenu par un index, pas par une lecture
 * préalable qu'une écriture concurrente pourrait devancer.
 */
@Injectable()
export class PairsService implements OnModuleInit {
  private readonly logger = new Logger(PairsService.name);

  constructor(
    @InjectModel(Pair.name) private readonly pairModel: Model<Pair>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {}

  /**
   * Les index uniques avant la première requête : un doublon de nom n'est
   * refusé que par eux, et Mongoose les construit sans que les écritures
   * l'attendent. Nest attend cette promesse avant d'ouvrir le port.
   */
  async onModuleInit(): Promise<void> {
    await this.pairModel.init();
  }

  async list(ownerId: string): Promise<PairRecord[]> {
    const stored = await this.pairModel
      .find({ ownerId: this.requireOwner(ownerId) })
      .sort({ createdAt: 1, _id: 1 })
      .lean<Pair[]>()
      .exec();
    return stored.map(toPairRecord);
  }

  async create(ownerId: string, body: unknown): Promise<PairRecord> {
    const owner = this.requireOwner(ownerId);
    const issues = checkPairCreate(body);
    if (issues.length > 0) throw invalidPair(issues);
    const { exchange, pair } = body as PairCreate;

    const settings = await this.readTradingSettings(owner);
    this.refuseIfNotMigrated(settings);
    if (!isPlainObject(settings) || !isPlainObject(settings[exchange])) {
      throw unknownExchange(exchange);
    }

    // Une borne contre l'emballement, pas une garantie : deux créations
    // simultanées à 99 paires en font 101. Le prix d'un verrou serait sans
    // rapport avec le risque.
    const count = await this.pairModel.countDocuments({ ownerId: owner });
    if (count >= MAX_PAIRS_PER_ACCOUNT) throw pairsFull();

    const now = new Date();
    try {
      const created = await this.pairModel.create({
        ...this.storedFieldsOf(pair),
        pairId: `pr_${randomBytes(12).toString('hex')}`,
        ownerId: owner,
        exchange,
        version: 1,
        createdAt: now,
        storedAt: now,
      });
      return toPairRecord(created.toObject<Pair>());
    } catch (error) {
      throw await this.nameTakenOr(error, owner, exchange, pair.name);
    }
  }

  async replace(
    ownerId: string,
    pairId: string,
    body: unknown,
  ): Promise<PairRecord> {
    const owner = this.requireOwner(ownerId);
    const issues = checkPairWrite(body);
    if (issues.length > 0) throw invalidPair(issues);
    const { pair, expectedVersion } = body as PairWrite;

    this.refuseIfNotMigrated(await this.readTradingSettings(owner));

    // La paire entière remplace la précédente : un champ facultatif absent
    // du corps est retiré, pas conservé de la version d'avant. Pour la
    // provenance, c'est ce qui délie une paire de la bibliothèque (une
    // stratégie codée choisie à la place).
    const update: UpdateQuery<Pair> = {
      $set: { ...this.storedFieldsOf(pair), storedAt: new Date() },
      $inc: { version: 1 },
    };
    const absent = (['enabled', 'strategy', 'provenance'] as const).filter(
      (field) => pair[field] === undefined,
    );
    if (absent.length > 0) {
      update.$unset = Object.fromEntries(absent.map((field) => [field, '']));
    }

    let updated: Pair | null;
    try {
      updated = await this.pairModel
        .findOneAndUpdate(
          { ownerId: owner, pairId, version: expectedVersion },
          update,
          { returnDocument: 'after' },
        )
        .lean<Pair>()
        .exec();
    } catch (error) {
      const current = await this.findRecord(owner, pairId);
      throw await this.nameTakenOr(
        error,
        owner,
        current?.exchange ?? '',
        pair.name,
      );
    }

    if (updated === null) {
      throw staleVersion(await this.findRecord(owner, pairId));
    }
    return toPairRecord(updated);
  }

  /**
   * Une suppression réelle (décidé le 2026-12-01) : le compte fait autorité,
   * aucun appareil n'a à l'apprendre plus tard. Elle laisse une ligne au
   * journal — compte, paire, version, stratégie — pour qu'on puisse dire
   * après coup ce qui a été retiré. L'historique complet des paires est un
   * chantier à part (`hyperliquid-mobile/docs/roadmap.md`).
   */
  async remove(
    ownerId: string,
    pairId: string,
    expectedVersionParam: unknown,
  ): Promise<void> {
    const owner = this.requireOwner(ownerId);
    // Le paramètre de requête arrive en chaîne : converti en chiffres
    // seulement, pour que `3abc` ou `3.0` soient refusés et non lus.
    const expectedVersion =
      typeof expectedVersionParam === 'string' &&
      /^[0-9]+$/.test(expectedVersionParam)
        ? Number(expectedVersionParam)
        : expectedVersionParam;
    const issues = checkExpectedVersion(expectedVersion);
    if (issues.length > 0) throw invalidPair(issues);

    this.refuseIfNotMigrated(await this.readTradingSettings(owner));

    const deleted = await this.pairModel
      .findOneAndDelete({
        ownerId: owner,
        pairId,
        version: expectedVersion as number,
      })
      .lean<Pair>()
      .exec();

    if (deleted === null) {
      throw staleVersion(await this.findRecord(owner, pairId));
    }

    const strategy = isPlainObject(deleted.strategy) ? deleted.strategy : null;
    const strategyName =
      strategy === null
        ? 'none'
        : ([strategy.name, strategy.shortname].find(
            (value): value is string => typeof value === 'string',
          ) ?? '?');
    const provenance = deleted.provenance
      ? `"${deleted.provenance.name}" ${deleted.provenance.strategyId} v${deleted.provenance.version}`
      : 'none';
    this.logger.log(
      `Pair deleted: account ${owner}, ${deleted.exchange}/${deleted.name} ` +
        `${deleted.interval}, id ${deleted.pairId}, version ${deleted.version}, ` +
        `enabled ${deleted.enabled === true}, strategy "${strategyName}", ` +
        `from library ${provenance}.`,
    );
  }

  /**
   * L'interrupteur d'un exchange, le seul réglage resté sur le compte. Un
   * seul champ écrit, jamais tout `tradingSettings` : c'était l'écrasement
   * que l'étape 5a supprime.
   */
  async setExchangeEnabled(
    ownerId: string,
    exchange: string,
    body: unknown,
  ): Promise<ExchangeSwitchState> {
    const owner = this.requireOwner(ownerId);
    const issues = [
      ...checkExchangeKey(exchange),
      ...checkExchangeSwitch(body),
    ];
    if (issues.length > 0) throw invalidPair(issues);
    const { enabled } = body as { enabled: boolean };

    // `exchange` a passé `EXCHANGE_KEY_PATTERN` : ni point ni dollar, il ne
    // peut pas détourner le chemin écrit.
    const updated = await this.userModel
      .findOneAndUpdate(
        { _id: owner, [`tradingSettings.${exchange}`]: { $type: 'object' } },
        { $set: { [`tradingSettings.${exchange}.enabled`]: enabled } },
        { returnDocument: 'after' },
      )
      .select('_id')
      .lean()
      .exec();

    if (updated === null) throw unknownExchange(exchange);
    return { exchange, enabled };
  }

  /** Un utilisateur tel que `/auth/me` le rend : ses paires assemblées dans `tradingSettings`. */
  async viewOf(user: User): Promise<AccountView> {
    const owner = String(user._id);
    const records = await this.list(owner);
    return this.assemble(user, records);
  }

  /**
   * Tous les utilisateurs, pour le bot : deux requêtes en tout (les comptes,
   * puis toutes les paires), jamais une par utilisateur.
   */
  async viewsOf(users: User[]): Promise<AccountView[]> {
    const stored = await this.pairModel
      .find({})
      .sort({ createdAt: 1, _id: 1 })
      .lean<Pair[]>()
      .exec();
    const byOwner = new Map<string, PairRecord[]>();
    for (const pair of stored) {
      const list = byOwner.get(pair.ownerId) ?? [];
      list.push(toPairRecord(pair));
      byOwner.set(pair.ownerId, list);
    }
    return users.map((user) =>
      this.assemble(user, byOwner.get(String(user._id)) ?? []),
    );
  }

  /** Retire toutes les paires d'un compte : la suppression d'un utilisateur. */
  async removeAllOf(ownerId: string): Promise<number> {
    const result = await this.pairModel.deleteMany({ ownerId }).exec();
    return result.deletedCount;
  }

  /**
   * `minimize: false` : le schéma `User` retire par défaut les objets vides
   * de ce qu'il rend. Mesuré le 2026-12-01, `/auth/me` effaçait ainsi le
   * `settings: {}` d'une stratégie rangée dans `tradingSettings`, alors que la
   * collection `pairs` le rend tel qu'écrit. Les deux chemins rendent
   * désormais ce qui est rangé, sans rien retirer.
   */
  private assemble(user: User, records: PairRecord[]): AccountView {
    const plain = user.toObject({ minimize: false }) as Record<string, unknown>;
    const { tradingSettings, warnings } = assembleTradingSettings(
      plain.tradingSettings,
      records,
    );
    for (const warning of warnings) {
      this.logger.warn(`[${String(plain.username)}] ${warning}`);
    }
    return { ...plain, tradingSettings };
  }

  /**
   * Le `sub` d'un jeton utilisateur est l'`_id` du compte. Un autre `sub` ne
   * désigne aucun compte : refusé avant d'atteindre une requête, où Mongoose
   * le ferait échouer en `500`.
   */
  private requireOwner(ownerId: string): string {
    if (!isValidObjectId(ownerId)) {
      throw new UnauthorizedException('Invalid token');
    }
    return ownerId;
  }

  private async readTradingSettings(owner: string): Promise<unknown> {
    const user = await this.userModel
      .findById(owner)
      .select('tradingSettings')
      .lean<{ tradingSettings?: unknown }>()
      .exec();
    if (user === null) throw new UnauthorizedException('Unknown account');
    return user.tradingSettings;
  }

  private refuseIfNotMigrated(settings: unknown): void {
    const count = legacyPairCount(settings);
    if (count > 0) throw pairsNotMigrated(count);
  }

  private async findRecord(
    owner: string,
    pairId: string,
  ): Promise<PairRecord | null> {
    const stored = await this.pairModel
      .findOne({ ownerId: owner, pairId })
      .lean<Pair>()
      .exec();
    return stored === null ? null : toPairRecord(stored);
  }

  /** Les champs de la paire tels qu'ils se rangent, sans `undefined`. */
  private storedFieldsOf(pair: PairDocument): Partial<Pair> {
    const fields: Partial<Pair> = {
      name: pair.name,
      ratio: pair.ratio,
      interval: pair.interval,
    };
    if (pair.enabled !== undefined) fields.enabled = pair.enabled;
    if (pair.strategy !== undefined) fields.strategy = pair.strategy;
    if (pair.provenance !== undefined) {
      const { strategyId, version, name } = pair.provenance;
      fields.provenance = { strategyId, version, name };
    }
    return fields;
  }

  /**
   * Un doublon sur l'index du nom devient `PAIR_NAME_TAKEN`, avec la paire
   * qui porte déjà ce nom. Toute autre erreur repart telle quelle.
   */
  private async nameTakenOr(
    error: unknown,
    owner: string,
    exchange: string,
    name: string,
  ): Promise<unknown> {
    if (!isDuplicateName(error)) return error;
    const stored = await this.pairModel
      .findOne({ ownerId: owner, exchange, name })
      .lean<Pair>()
      .exec();
    return stored === null ? error : pairNameTaken(toPairRecord(stored));
  }
}

function isDuplicateName(error: unknown): boolean {
  if (!isPlainObject(error) && !(error instanceof Error)) return false;
  const { code, keyPattern } = error as {
    code?: unknown;
    keyPattern?: unknown;
  };
  return code === 11000 && isPlainObject(keyPattern) && 'name' in keyPattern;
}
