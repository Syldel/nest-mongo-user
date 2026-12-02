import {
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, UpdateQuery } from 'mongoose';
import {
  checkStrategyLibraryExpectedVersion,
  checkStrategyLibraryWrite,
  MAX_STRATEGY_LIBRARY_DOCUMENTS,
  type StrategyLibraryRecord,
  type StrategyLibraryWrite,
} from '@syldel/trading-shared-types';
import { STRATEGIES_CONNECTION, Strategy } from './strategy.schema';
import {
  invalidStrategyDocument,
  staleStrategyVersion,
  strategyLibraryFull,
} from './strategy-errors';
import {
  storedFieldsOf,
  toStrategyRecord,
  versionParamOf,
} from './strategy-record';

/**
 * La bibliothèque des stratégies du compte (étape 5b). Le contrat, ses routes
 * et ses refus : `@syldel/trading-shared-types`, `strategy-library.ts`.
 *
 * Le même mécanisme que les paires : chaque écriture est **une seule
 * opération Mongo** conditionnée sur (`ownerId`, `strategyId`, `version`),
 * donc deux appareils qui écrivent la même version ne réussissent pas tous
 * les deux. Une création (version attendue 0) est un `insert`, que l'index
 * unique refuse si l'`id` existe déjà.
 *
 * Le module ne lit rien des comptes : le propriétaire est le `sub` du jeton,
 * et rien ici ne vérifie qu'il désigne un utilisateur existant — c'est le
 * travail du garde, qui a vérifié la signature.
 */
@Injectable()
export class StrategiesService implements OnModuleInit {
  private readonly logger = new Logger(StrategiesService.name);

  constructor(
    @InjectModel(Strategy.name, STRATEGIES_CONNECTION)
    private readonly strategyModel: Model<Strategy>,
  ) {}

  /**
   * Les index avant la première requête : l'unicité de l'`id` n'est tenue que
   * par eux, et la purge des traces par l'index TTL.
   */
  async onModuleInit(): Promise<void> {
    await this.strategyModel.init();
  }

  /** Tous les documents du compte, traces comprises, dans l'ordre où le compte les a reçus. */
  async list(ownerId: string): Promise<StrategyLibraryRecord[]> {
    const stored = await this.strategyModel
      .find({ ownerId: this.requireOwner(ownerId) })
      .sort({ _id: 1 })
      .lean<Strategy[]>()
      .exec();
    return stored.map(toStrategyRecord);
  }

  /**
   * `PUT /strategies/:id` : crée à la version attendue 0, remplace sinon. Le
   * document entier remplace le précédent, et une écriture sur une trace la
   * fait revivre.
   */
  async write(
    ownerId: string,
    strategyId: string,
    body: unknown,
  ): Promise<StrategyLibraryRecord> {
    const owner = this.requireOwner(ownerId);
    const issues = checkStrategyLibraryWrite(body, strategyId);
    if (issues.length > 0) throw invalidStrategyDocument(issues);
    const { document, expectedVersion } = body as StrategyLibraryWrite;

    return expectedVersion === 0
      ? this.create(owner, strategyId, document)
      : this.replace(owner, strategyId, document, expectedVersion);
  }

  /**
   * `DELETE /strategies/:id?expectedVersion=n` : marque le document au lieu
   * de l'effacer. La trace garde le contenu, et l'index TTL l'efface
   * `STRATEGY_TRACE_RETENTION_DAYS` jours plus tard. Supprimer une trace à sa
   * version la rend telle quelle : une suppression rejouée après une coupure
   * ne fait pas monter la version.
   */
  async remove(
    ownerId: string,
    strategyId: string,
    expectedVersionParam: unknown,
  ): Promise<StrategyLibraryRecord> {
    const owner = this.requireOwner(ownerId);
    const expectedVersion = versionParamOf(expectedVersionParam);
    const issues = checkStrategyLibraryExpectedVersion(expectedVersion, 1);
    if (issues.length > 0) throw invalidStrategyDocument(issues);

    const now = new Date();
    const trace = await this.strategyModel
      .findOneAndUpdate(
        {
          ownerId: owner,
          strategyId,
          version: expectedVersion as number,
          deletedAt: null,
        },
        { $set: { deletedAt: now, storedAt: now }, $inc: { version: 1 } },
        { returnDocument: 'after' },
      )
      .lean<Strategy>()
      .exec();

    if (trace !== null) {
      this.logger.log(
        `Strategy deleted: account ${owner}, "${trace.name}", id ${trace.strategyId}, ` +
          `trace version ${trace.version}, purged after ${now.toISOString()} + retention.`,
      );
      return toStrategyRecord(trace);
    }

    const current = await this.findRecord(owner, strategyId);
    if (
      current !== null &&
      current.deletedAt !== null &&
      current.version === expectedVersion
    ) {
      return current;
    }
    throw staleStrategyVersion(current);
  }

  /**
   * Ce que le compte tient pour ce document, trace comprise, ou `null` : la
   * marketplace publie ce contenu-là, jamais celui d'une requête.
   */
  async currentRecord(
    ownerId: string,
    strategyId: string,
  ): Promise<StrategyLibraryRecord | null> {
    return this.findRecord(this.requireOwner(ownerId), strategyId);
  }

  /** Retire toute la bibliothèque d'un compte, traces comprises : la suppression d'un utilisateur. */
  async removeAllOf(ownerId: string): Promise<number> {
    const result = await this.strategyModel.deleteMany({ ownerId }).exec();
    return result.deletedCount;
  }

  private async create(
    owner: string,
    strategyId: string,
    document: StrategyLibraryWrite['document'],
  ): Promise<StrategyLibraryRecord> {
    // Une borne contre l'emballement, pas une garantie : deux créations
    // simultanées à 499 documents en font 501. Les traces comptent, et la
    // purge les retire au bout de leur délai.
    const count = await this.strategyModel.countDocuments({ ownerId: owner });
    if (count >= MAX_STRATEGY_LIBRARY_DOCUMENTS) {
      // Un `id` déjà rangé n'est pas une création : son conflit passe avant
      // la limite, qui ne le concerne pas.
      const current = await this.findRecord(owner, strategyId);
      if (current !== null) throw staleStrategyVersion(current);
      throw strategyLibraryFull();
    }

    try {
      const created = await this.strategyModel.create({
        ...storedFieldsOf(document),
        strategyId,
        ownerId: owner,
        version: 1,
        storedAt: new Date(),
        deletedAt: null,
      });
      return toStrategyRecord(created.toObject<Strategy>());
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // Deux appareils qui créent le même `id` : le second apprend ce que
      // le premier a rangé, au lieu de l'écraser.
      throw staleStrategyVersion(await this.findRecord(owner, strategyId));
    }
  }

  private async replace(
    owner: string,
    strategyId: string,
    document: StrategyLibraryWrite['document'],
    expectedVersion: number,
  ): Promise<StrategyLibraryRecord> {
    const update: UpdateQuery<Strategy> = {
      $set: {
        ...storedFieldsOf(document),
        storedAt: new Date(),
        deletedAt: null,
      },
      $inc: { version: 1 },
    };
    // Le document entier remplace le précédent : une description ou une
    // origine retirée dans l'app est retirée ici, pas conservée de la version
    // d'avant.
    const unset: Record<string, ''> = {};
    if (document.description === undefined) unset.description = '';
    if (document.forkedFrom === undefined) unset.forkedFrom = '';
    if (Object.keys(unset).length > 0) update.$unset = unset;

    const updated = await this.strategyModel
      .findOneAndUpdate(
        { ownerId: owner, strategyId, version: expectedVersion },
        update,
        { returnDocument: 'after' },
      )
      .lean<Strategy>()
      .exec();

    if (updated === null) {
      throw staleStrategyVersion(await this.findRecord(owner, strategyId));
    }
    return toStrategyRecord(updated);
  }

  private async findRecord(
    owner: string,
    strategyId: string,
  ): Promise<StrategyLibraryRecord | null> {
    const stored = await this.strategyModel
      .findOne({ ownerId: owner, strategyId })
      .lean<Strategy>()
      .exec();
    return stored === null ? null : toStrategyRecord(stored);
  }

  /** Un jeton sans `sub` ne désigne aucun propriétaire : refusé avant toute requête. */
  private requireOwner(ownerId: string | undefined): string {
    if (typeof ownerId !== 'string' || ownerId.trim() === '') {
      throw new UnauthorizedException('Invalid token');
    }
    return ownerId;
  }
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}
