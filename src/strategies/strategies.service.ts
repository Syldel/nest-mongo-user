import {
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, UpdateQuery } from 'mongoose';
import {
  checkForkedFromChange,
  checkStrategyLibraryExpectedVersion,
  checkStrategyLibraryWrite,
  MAX_STRATEGY_LIBRARY_DOCUMENTS,
  type StrategyForkOrigin,
  type StrategyLibraryDocument,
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

  /**
   * Range la copie que la marketplace a faite (`POST /marketplace/:publishedId/import`), version
   * 1 : le **seul** chemin qui écrit `forkedFrom` (contrat 0.47.0). Le document est construit et
   * contrôlé par `MarketplaceService`, jamais reçu d'un client.
   *
   * Rend `null` si l'`id` est déjà pris — une autre requête passée entre la lecture de l'appelant
   * et cette insertion : à lui de relire et de juger, rejeu ou conflit.
   */
  async insertImported(
    ownerId: string,
    document: StrategyLibraryDocument & { forkedFrom: StrategyForkOrigin },
  ): Promise<StrategyLibraryRecord | null> {
    const owner = this.requireOwner(ownerId);
    // La même borne que `create`, traces comprises.
    const count = await this.strategyModel.countDocuments({ ownerId: owner });
    if (count >= MAX_STRATEGY_LIBRARY_DOCUMENTS) throw strategyLibraryFull();

    try {
      const created = await this.strategyModel.create({
        ...storedFieldsOf(document),
        strategyId: document.id,
        ownerId: owner,
        version: 1,
        storedAt: new Date(),
        deletedAt: null,
      });
      return toStrategyRecord(created.toObject<Strategy>());
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      return null;
    }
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
    // `forkedFrom` n'est écrit que par le compte, à l'import (contrats 0.46.0
    // et 0.47.0) : jamais réécrit ni retiré par un remplacement. Absent du
    // corps, le compte garde le sien — une app qui ne connaît pas le champ le
    // perdait (mesuré le 2026-12-02). Envoyé,
    // la condition plus bas garantit déjà qu'il égale celui rangé : retirer
    // ce `delete` ne fait tomber aucun test (mesuré le 2026-12-02). Gardé pour
    // que l'écriture ne dépende pas de cette condition pour ne pas le toucher.
    const fields: Partial<ReturnType<typeof storedFieldsOf>> =
      storedFieldsOf(document);
    delete fields.forkedFrom;
    const update: UpdateQuery<Strategy> = {
      $set: { ...fields, storedAt: new Date(), deletedAt: null },
      $inc: { version: 1 },
    };
    // Le reste du document remplace le précédent : une description retirée
    // dans l'app est retirée ici, pas conservée de la version d'avant.
    if (document.description === undefined) {
      update.$unset = { description: '' };
    }

    // Une origine envoyée doit être celle que le compte range : la condition
    // fait partie de l'écriture, pour qu'aucune autre ne passe entre une
    // lecture et elle. Champ par champ, l'ordre des clés d'un sous-document
    // comptant pour une égalité d'objet.
    const filter: QueryFilter<Strategy> = {
      ownerId: owner,
      strategyId,
      version: expectedVersion,
    };
    if (document.forkedFrom !== undefined) {
      const { publishedId, version, name, author } = document.forkedFrom;
      Object.assign(filter, {
        'forkedFrom.publishedId': publishedId,
        'forkedFrom.version': version,
        'forkedFrom.name': name,
        'forkedFrom.author': author,
      });
    }

    const updated = await this.strategyModel
      .findOneAndUpdate(filter, update, { returnDocument: 'after' })
      .lean<Strategy>()
      .exec();

    if (updated === null) {
      const current = await this.findRecord(owner, strategyId);
      // À la bonne version, seule l'origine a pu faire échouer la condition :
      // `400` qui la nomme, et non un conflit qu'aucune relecture ne résoudrait.
      if (current !== null && current.version === expectedVersion) {
        const issues = checkForkedFromChange(
          current.forkedFrom,
          document.forkedFrom,
        );
        if (issues.length > 0) throw invalidStrategyDocument(issues);
      }
      throw staleStrategyVersion(current);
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
