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
  type BotExchange,
  type ExchangeSwitchState,
  type IExchange,
  type PairCreate,
  type PairDocument,
  type PairRecord,
  type PairWrite,
} from '@syldel/trading-shared-types';
import { User } from '../users/user.schema';
import { Pair } from './pair.schema';
import { PairVersion, type PairVersionEnd } from './pair-version.schema';
import { ExchangeSwitchEntry } from './exchange-switch.schema';
import { BotDecisionsService } from './bot-decisions.service';
import {
  invalidPair,
  pairNameTaken,
  pairsFull,
  pairsNotMigrated,
  pairsNotMigratedForBot,
  staleVersion,
  unknownExchange,
} from './pair-errors';
import {
  assembleBotTradingSettings,
  assembleTradingSettings,
  isPlainObject,
  legacyPairCount,
  toPairRecord,
} from './trading-settings-assembly';

/** Un utilisateur tel que le rendent `/auth/me` et `/internal/users`. */
export type AccountView = Record<string, unknown> & {
  tradingSettings: Record<string, IExchange>;
};

/** Un utilisateur tel que le rend `/internal/users`, au bot : ses paires portent leur `id` et leur `version`. */
export type BotAccountView = Record<string, unknown> & {
  tradingSettings: Record<string, BotExchange>;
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
    @InjectModel(PairVersion.name)
    private readonly versionModel: Model<PairVersion>,
    @InjectModel(ExchangeSwitchEntry.name)
    private readonly switchModel: Model<ExchangeSwitchEntry>,
    private readonly decisionsService: BotDecisionsService,
  ) {}

  /**
   * Les index uniques avant la première requête : un doublon de nom n'est
   * refusé que par eux, et Mongoose les construit sans que les écritures
   * l'attendent. Nest attend cette promesse avant d'ouvrir le port.
   */
  async onModuleInit(): Promise<void> {
    await this.pairModel.init();
    await this.versionModel.init();
    await this.switchModel.init();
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

    const outgoing = await this.readOutgoingVersion(
      owner,
      pairId,
      expectedVersion,
    );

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

    // La fin de la version remplacée est le début de la suivante, au même
    // instant : aucune période ne se chevauche, aucune ne laisse de trou.
    await this.archive(outgoing, updated, updated.storedAt, 'replaced');
    return toPairRecord(updated);
  }

  /**
   * La version que l'écriture va remplacer, lue **avant** elle, pour l'archiver.
   *
   * Sans course possible : l'écriture qui suit n'aboutit que si la paire est
   * toujours à `expectedVersion`, et toute écriture augmente la version. Si
   * elle aboutit, ce qui est lu ici est donc exactement ce qu'elle a remplacé.
   *
   * Une lecture qui échoue ne bloque rien : elle rend `null`, l'écriture se
   * fait, et c'est l'archive qui dira la version perdue.
   */
  private async readOutgoingVersion(
    owner: string,
    pairId: string,
    expectedVersion: number,
  ): Promise<Pair | null> {
    try {
      return await this.pairModel
        .findOne({ ownerId: owner, pairId, version: expectedVersion })
        .lean<Pair>()
        .exec();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Pair version not read before its replacement: account ${owner}, id ${pairId}, ` +
          `version ${expectedVersion}: ${message}. It will not be archived.`,
      );
      return null;
    }
  }

  /**
   * Archive la version qui n'est plus la version courante (`PairVersion`).
   *
   * **Ne lève jamais** : la paire est déjà écrite ou supprimée, et désactiver
   * une paire ne doit jamais dépendre de son historique. Un échec est journalisé
   * en erreur avec le contenu entier de la version, qui n'existe alors plus
   * nulle part ailleurs ; dans l'archive, il se voit comme un numéro manquant.
   *
   * @param outgoing la version qui s'en va, `null` si elle n'a pas pu être lue.
   * @param after ce qui l'a remplacée (pour nommer la paire dans le journal).
   */
  private async archive(
    outgoing: Pair | null,
    after: Pair,
    validTo: Date,
    endedBy: PairVersionEnd,
  ): Promise<void> {
    const where = `account ${after.ownerId}, ${after.exchange}/${after.name}, id ${after.pairId}`;

    if (outgoing === null) {
      this.logger.error(
        `Pair version NOT archived (${where}): the version ${endedBy} at ${validTo.toISOString()} ` +
          'could not be read before. Its number is missing from pair_versions.',
      );
      return;
    }

    // Sans `_id` : celui de la paire ne change pas d'une version à l'autre, et
    // deux versions d'une même paire auraient le même dans l'archive.
    const { _id, ...fields } = outgoing as Pair & { _id?: unknown };
    void _id;

    try {
      await this.versionModel.create({ ...fields, validTo, endedBy });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Pair version NOT archived (${where}, version ${outgoing.version}, ${endedBy} at ` +
          `${validTo.toISOString()}): ${message}. Its content, kept nowhere else: ` +
          JSON.stringify(fields),
      );
    }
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

    await this.archive(deleted, deleted, new Date(), 'deleted');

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
    // `before` : la valeur d'avant, lue dans la même opération que l'écriture,
    // pour le journal de l'interrupteur.
    const before = await this.userModel
      .findOneAndUpdate(
        { _id: owner, [`tradingSettings.${exchange}`]: { $type: 'object' } },
        { $set: { [`tradingSettings.${exchange}.enabled`]: enabled } },
        { returnDocument: 'before' },
      )
      .select(`tradingSettings.${exchange}.enabled`)
      .lean<{ tradingSettings?: Record<string, { enabled?: unknown }> }>()
      .exec();

    if (before === null) throw unknownExchange(exchange);

    const from = before.tradingSettings?.[exchange]?.enabled;
    await this.journalSwitch(
      owner,
      exchange,
      typeof from === 'boolean' ? from : null,
      enabled,
    );
    return { exchange, enabled };
  }

  /**
   * Inscrit le changement de l'interrupteur (`ExchangeSwitchEntry`).
   *
   * **Ne lève jamais**, pour la même raison que `archive` : l'interrupteur est
   * déjà écrit. Un échec est journalisé en erreur avec ce qui manquera au
   * journal ; dans le journal, il se voit quand le `from` de la ligne suivante
   * n'est pas le `to` de la précédente.
   */
  private async journalSwitch(
    owner: string,
    exchange: string,
    from: boolean | null,
    to: boolean,
  ): Promise<void> {
    const at = new Date();
    try {
      await this.switchModel.create({ ownerId: owner, exchange, from, to, at });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Exchange switch NOT journaled: account ${owner}, ${exchange} ${String(from)} → ${to} ` +
          `at ${at.toISOString()}: ${message}.`,
      );
    }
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
   *
   * **Refusé en entier** si un compte garde des paires à l'ancien emplacement
   * (depuis le 2026-12-10) : elles n'ont ni `id` ni `version`, que le bot
   * reçoit désormais (`BotPair`). Le servir sans elles ferait disparaître ses
   * positions du bot sans un mot ; refuser la liste entière, au contraire, se
   * voit : le bot garde la dernière qu'il a lue, et alerte.
   */
  async viewsOf(users: User[]): Promise<BotAccountView[]> {
    const plain = users.map(
      (user) => user.toObject({ minimize: false }) as Record<string, unknown>,
    );
    const unmigrated = plain
      .map((user) => ({
        username: String(user.username),
        count: legacyPairCount(user.tradingSettings),
      }))
      .filter((account) => account.count > 0);
    if (unmigrated.length > 0) throw pairsNotMigratedForBot(unmigrated);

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
    return plain.map((user) => {
      const { tradingSettings, warnings } = assembleBotTradingSettings(
        user.tradingSettings,
        byOwner.get(String(user._id)) ?? [],
      );
      this.logWarnings(user, warnings);
      return { ...user, tradingSettings };
    });
  }

  /**
   * Retire toutes les paires d'un compte : la suppression d'un utilisateur. Leur
   * historique part avec elles, comme le reste du compte : il ne se rattache
   * plus à rien.
   */
  async removeAllOf(ownerId: string): Promise<number> {
    const result = await this.pairModel.deleteMany({ ownerId }).exec();
    await this.versionModel.deleteMany({ ownerId }).exec();
    await this.switchModel.deleteMany({ ownerId }).exec();
    // Les décisions du bot (étape 4a) nomment ces paires : elles partent avec elles.
    await this.decisionsService.removeAllOf(ownerId);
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
    this.logWarnings(plain, warnings);
    return { ...plain, tradingSettings };
  }

  private logWarnings(
    user: Record<string, unknown>,
    warnings: readonly string[],
  ): void {
    for (const warning of warnings) {
      this.logger.warn(`[${String(user.username)}] ${warning}`);
    }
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
