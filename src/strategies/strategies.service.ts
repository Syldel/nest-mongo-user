import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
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
import { Strategy } from './strategy.schema';
import { WORKSPACE_CONNECTION } from '../database/workspace-connection';
import {
  invalidStrategyDocument,
  staleStrategyVersion,
  strategyLibraryFull,
} from './strategy-errors';
import { storedFieldsOf, toStrategyRecord } from './strategy-record';
import { versionParamOf } from '../versioned-documents/version-param';
import { VersionedDocumentStore } from '../versioned-documents/versioned-document-store';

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
 * Ce mécanisme est commun depuis le 2026-12-15 (`VersionedDocumentStore`),
 * pour servir aussi les charts de la watchlist. Ce service garde ce qui est
 * propre aux stratégies : le contrat et ses contrôles, les mots des refus,
 * l'origine d'une copie de la marketplace.
 *
 * Le module ne lit rien des comptes : le propriétaire est le `sub` du jeton,
 * et rien ici ne vérifie qu'il désigne un utilisateur existant — c'est le
 * travail du garde, qui a vérifié la signature.
 */
@Injectable()
export class StrategiesService implements OnModuleInit {
  private readonly logger = new Logger(StrategiesService.name);
  private readonly store: VersionedDocumentStore<
    Strategy,
    StrategyLibraryRecord
  >;

  constructor(
    @InjectModel(Strategy.name, WORKSPACE_CONNECTION)
    private readonly strategyModel: Model<Strategy>,
  ) {
    this.store = new VersionedDocumentStore({
      model: strategyModel,
      idField: 'strategyId',
      limit: MAX_STRATEGY_LIBRARY_DOCUMENTS,
      toRecord: toStrategyRecord,
      logger: this.logger,
      label: 'Strategy',
      describe: (stored) => `"${stored.name}", id ${stored.strategyId}`,
      stale: staleStrategyVersion,
      full: strategyLibraryFull,
    });
  }

  /**
   * Les index avant la première requête : l'unicité de l'`id` n'est tenue que
   * par eux, et la purge des traces par l'index TTL.
   */
  async onModuleInit(): Promise<void> {
    await this.strategyModel.init();
  }

  /** Tous les documents du compte, traces comprises, dans l'ordre où le compte les a reçus. */
  list(ownerId: string): Promise<StrategyLibraryRecord[]> {
    return this.store.list(this.store.requireOwner(ownerId));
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
    const owner = this.store.requireOwner(ownerId);
    const issues = checkStrategyLibraryWrite(body, strategyId);
    if (issues.length > 0) throw invalidStrategyDocument(issues);
    const { document, expectedVersion } = body as StrategyLibraryWrite;

    return expectedVersion === 0
      ? this.store.create(owner, strategyId, storedFieldsOf(document))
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
    const owner = this.store.requireOwner(ownerId);
    const expectedVersion = versionParamOf(expectedVersionParam);
    const issues = checkStrategyLibraryExpectedVersion(expectedVersion, 1);
    if (issues.length > 0) throw invalidStrategyDocument(issues);

    return this.store.remove(owner, strategyId, expectedVersion as number);
  }

  /**
   * Ce que le compte tient pour ce document, trace comprise, ou `null` : la
   * marketplace publie ce contenu-là, jamais celui d'une requête.
   */
  async currentRecord(
    ownerId: string,
    strategyId: string,
  ): Promise<StrategyLibraryRecord | null> {
    return this.store.find(this.store.requireOwner(ownerId), strategyId);
  }

  /**
   * Range la copie que la marketplace a faite (`POST
   * /marketplace/:publishedId/import`), version 1 : le **seul** chemin qui
   * écrit `forkedFrom` (contrat 0.47.0). Le document est construit et contrôlé
   * par `MarketplaceService`, jamais reçu d'un client.
   *
   * Rend `null` si l'`id` est déjà pris — une autre requête passée entre la
   * lecture de l'appelant et cette insertion : à lui de relire et de juger,
   * rejeu ou conflit.
   */
  async insertImported(
    ownerId: string,
    document: StrategyLibraryDocument & { forkedFrom: StrategyForkOrigin },
  ): Promise<StrategyLibraryRecord | null> {
    // La même borne que `create`, traces comprises.
    return this.store.insertIfAbsent(
      this.store.requireOwner(ownerId),
      document.id,
      storedFieldsOf(document),
    );
  }

  /** Retire toute la bibliothèque d'un compte, traces comprises : la suppression d'un utilisateur. */
  removeAllOf(ownerId: string): Promise<number> {
    return this.store.removeAllOf(ownerId);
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

    // Une origine envoyée doit être celle que le compte range : la condition
    // fait partie de l'écriture, pour qu'aucune autre ne passe entre une
    // lecture et elle. Champ par champ, l'ordre des clés d'un sous-document
    // comptant pour une égalité d'objet.
    const conditions: Record<string, unknown> = {};
    if (document.forkedFrom !== undefined) {
      const { publishedId, version, name, author } = document.forkedFrom;
      Object.assign(conditions, {
        'forkedFrom.publishedId': publishedId,
        'forkedFrom.version': version,
        'forkedFrom.name': name,
        'forkedFrom.author': author,
      });
    }

    return this.store.replace(owner, strategyId, expectedVersion, {
      set: fields,
      // Le reste du document remplace le précédent : une description retirée
      // dans l'app est retirée ici, pas conservée de la version d'avant.
      unset: document.description === undefined ? ['description'] : [],
      conditions,
      // À la bonne version, seule l'origine a pu faire échouer la condition :
      // `400` qui la nomme, et non un conflit qu'aucune relecture ne
      // résoudrait.
      explainAtVersion: (current) => {
        const issues = checkForkedFromChange(
          current.forkedFrom,
          document.forkedFrom,
        );
        return issues.length > 0 ? invalidStrategyDocument(issues) : null;
      },
    });
  }
}
