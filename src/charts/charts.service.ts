import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  checkChartLayoutCoin,
  checkChartLayoutExpectedVersion,
  checkChartLayoutWrite,
  MAX_CHART_LAYOUTS,
  type ChartLayoutRecord,
  type ChartLayoutWrite,
} from '@syldel/trading-shared-types';
import { ChartLayout } from './chart-layout.schema';
import { WORKSPACE_CONNECTION } from '../database/workspace-connection';
import {
  chartLayoutsFull,
  invalidChartLayout,
  staleChartLayoutVersion,
} from './chart-layout-errors';
import { storedFieldsOf, toChartLayoutRecord } from './chart-layout-record';
import { VersionedDocumentStore } from '../versioned-documents/versioned-document-store';
import { versionParamOf } from '../versioned-documents/version-param';

/**
 * Les charts de la watchlist du compte (étape 4b de
 * `hyperliquid-mobile/docs/watchlist/account-sync.md`). Le contrat, ses routes
 * et ses refus : `@syldel/trading-shared-types`, `chart-layout.ts`.
 *
 * Le mécanisme est celui de la bibliothèque des stratégies
 * (`VersionedDocumentStore`) : une écriture est une seule opération Mongo
 * conditionnée sur la version, une création un `insert` que l'index unique
 * (`ownerId`, `coin`) refuse si la paire existe déjà, une suppression une
 * trace. **Un chart par paire** en découle : deux appareils qui ajoutent BTC
 * écrivent le même document, et le second apprend ce que le premier a rangé.
 *
 * Ce service ne garde que ce qui est propre aux charts : la paire prise dans
 * la requête (`?coin=`, jamais le chemin), le contrôle de l'enveloppe, et les
 * mots des refus. La configuration (`layout`) n'est jamais lue.
 */
@Injectable()
export class ChartsService implements OnModuleInit {
  private readonly logger = new Logger(ChartsService.name);
  private readonly store: VersionedDocumentStore<
    ChartLayout,
    ChartLayoutRecord
  >;

  constructor(
    @InjectModel(ChartLayout.name, WORKSPACE_CONNECTION)
    private readonly chartModel: Model<ChartLayout>,
  ) {
    this.store = new VersionedDocumentStore({
      model: chartModel,
      idField: 'coin',
      limit: MAX_CHART_LAYOUTS,
      toRecord: toChartLayoutRecord,
      logger: this.logger,
      label: 'Chart layout',
      describe: (stored) => `pair ${stored.coin}`,
      stale: staleChartLayoutVersion,
      full: chartLayoutsFull,
    });
  }

  /** Les index avant la première requête : l'unicité de la paire et la purge des traces. */
  async onModuleInit(): Promise<void> {
    await this.chartModel.init();
  }

  /** Tous les charts du compte, traces comprises, dans l'ordre où le compte les a reçus. */
  list(ownerId: string): Promise<ChartLayoutRecord[]> {
    return this.store.list(this.store.requireOwner(ownerId));
  }

  /**
   * `PUT /charts?coin=<paire>` : crée à la version attendue 0, remplace sinon.
   * Le chart entier remplace le précédent, et une écriture sur une trace la
   * fait revivre.
   */
  async write(
    ownerId: string,
    queryCoin: unknown,
    body: unknown,
  ): Promise<ChartLayoutRecord> {
    const owner = this.store.requireOwner(ownerId);
    const issues = checkChartLayoutWrite(body, queryCoin);
    if (issues.length > 0) throw invalidChartLayout(issues);
    const { document, expectedVersion } = body as ChartLayoutWrite;
    // Contrôlée égale à `queryCoin` par le contrat : la paire de l'adresse.
    const coin = document.coin;

    return expectedVersion === 0
      ? this.store.create(owner, coin, storedFieldsOf(document))
      : this.store.replace(owner, coin, expectedVersion, {
          set: storedFieldsOf(document),
        });
  }

  /**
   * `DELETE /charts?coin=<paire>&expectedVersion=n` : marque le chart au lieu
   * de l'effacer. La trace garde le contenu, et l'index TTL l'efface
   * `CHART_LAYOUT_TRACE_RETENTION_DAYS` jours plus tard. Retirer une trace à sa
   * version la rend telle quelle.
   */
  async remove(
    ownerId: string,
    queryCoin: unknown,
    expectedVersionParam: unknown,
  ): Promise<ChartLayoutRecord> {
    const owner = this.store.requireOwner(ownerId);
    const expectedVersion = versionParamOf(expectedVersionParam);
    const issues = [
      ...checkChartLayoutCoin(queryCoin),
      ...checkChartLayoutExpectedVersion(expectedVersion, 1),
    ];
    if (issues.length > 0) throw invalidChartLayout(issues);

    return this.store.remove(
      owner,
      queryCoin as string,
      expectedVersion as number,
    );
  }

  /** Retire tous les charts d'un compte, traces comprises : la suppression d'un utilisateur. */
  removeAllOf(ownerId: string): Promise<number> {
    return this.store.removeAllOf(ownerId);
  }
}
