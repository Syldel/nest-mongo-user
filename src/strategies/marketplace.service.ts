import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import type { Model } from 'mongoose';
import {
  checkMarketplacePublish,
  isPublishedStrategyId,
  type MarketplacePublish,
  type PublishedStrategy,
} from '@syldel/trading-shared-types';
import type { ActiveAccount } from '../auth/interfaces/active-account.interface';
import { toPublishedStrategy } from './marketplace-record';
import { PublishedStrategyVersion } from './published-strategy.schema';
import { StrategiesService } from './strategies.service';
import {
  invalidPublishRequest,
  publishConflict,
  stalePublishSource,
  unknownPublishedStrategy,
} from './strategy-errors';
import { STRATEGIES_CONNECTION } from './strategy.schema';

/** Ce que rend une publication, et si elle a créé une version. */
export interface PublishOutcome {
  published: PublishedStrategy;
  /** `false` : la dernière version publiée copiait déjà celle-ci, rendue telle quelle. */
  created: boolean;
}

/**
 * La marketplace (étape 5e). Le contrat, ses routes et ses refus :
 * `@syldel/trading-shared-types`, `strategy-marketplace.ts`.
 *
 * **Le compte publie ce qu'il range** : la requête nomme un document de la
 * bibliothèque et sa version, et le contenu copié est celui que le compte
 * tient à cette version, lu en une seule requête avec elle. Ce que l'app
 * aurait pu envoyer n'entre jamais dans la marketplace.
 *
 * Aucune transaction : une publication est **une seule insertion**, et les
 * deux index uniques (`published_version`, `source_version`) départagent deux
 * publications simultanées du même document.
 */
@Injectable()
export class MarketplaceService implements OnModuleInit {
  private readonly logger = new Logger(MarketplaceService.name);

  constructor(
    @InjectModel(PublishedStrategyVersion.name, STRATEGIES_CONNECTION)
    private readonly publishedModel: Model<PublishedStrategyVersion>,
    private readonly strategies: StrategiesService,
  ) {}

  /** Les index avant la première requête : ils départagent les publications simultanées. */
  async onModuleInit(): Promise<void> {
    await this.publishedModel.init();
  }

  /**
   * `GET /marketplace` : la dernière version de chaque fiche publiée, la plus
   * récemment publiée d'abord. Une fiche dont la dernière version est
   * dépubliée n'apparaît pas.
   */
  async list(viewerId: string): Promise<PublishedStrategy[]> {
    const latest = await this.publishedModel
      .aggregate<PublishedStrategyVersion>([
        { $sort: { publishedId: 1, version: -1 } },
        { $group: { _id: '$publishedId', latest: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$latest' } },
        { $match: { unpublishedAt: null } },
        { $sort: { publishedAt: -1, publishedId: 1 } },
      ])
      .exec();
    return latest.map((version) => toPublishedStrategy(version, viewerId));
  }

  /**
   * `POST /marketplace`. Une fiche par document source : la première
   * publication tire un `publishedId`, les suivantes ajoutent une version
   * sous le même. Rejouer la publication d'une version déjà publiée, sur une
   * fiche publiée, la rend sans en créer une autre.
   */
  async publish(
    account: ActiveAccount,
    body: unknown,
  ): Promise<PublishOutcome> {
    const issues = checkMarketplacePublish(body);
    if (issues.length > 0) throw invalidPublishRequest(issues);
    const { strategyId, version, description } = body as MarketplacePublish;

    const source = await this.strategies.currentRecord(account.id, strategyId);
    if (
      source === null ||
      source.deletedAt !== null ||
      source.version !== version
    ) {
      throw stalePublishSource(version, source);
    }

    const latest = await this.latestOfSource(account.id, strategyId);
    const replay = this.replayOf(latest, version, account.id);
    if (replay !== null) return replay;

    const next: PublishedStrategyVersion = {
      publishedId: latest?.publishedId ?? `pub_${randomUUID()}`,
      version: (latest?.version ?? 0) + 1,
      authorId: account.id,
      // Relu en base par `PermissionGuard`, jamais celui du jeton.
      author: account.username,
      sourceStrategyId: strategyId,
      sourceVersion: version,
      name: source.name,
      description,
      block: source.block,
      schemaVersion: source.schemaVersion,
      publishedAt: new Date(),
      unpublishedAt: null,
    };

    try {
      await this.publishedModel.create(next);
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // Une autre publication du même document est passée entre la lecture et
      // l'insertion. Si c'était la même version, elle est le résultat voulu.
      const replayed = this.replayOf(
        await this.latestOfSource(account.id, strategyId),
        version,
        account.id,
      );
      if (replayed !== null) return replayed;
      throw publishConflict();
    }

    this.logger.log(
      `Strategy published: account ${account.username} (${account.id}), "${next.name}", ` +
        `${next.publishedId} version ${next.version}, from ${strategyId} version ${version}.`,
    );
    return { published: toPublishedStrategy(next, account.id), created: true };
  }

  /**
   * `DELETE /marketplace/:publishedId` : marque la fiche, n'efface rien. Une
   * fiche déjà dépubliée est rendue telle quelle.
   *
   * ⚠️ Une publication de la même fiche au même instant peut passer après :
   * la réponse rend alors la nouvelle version, publiée — l'état réel, que
   * l'app affiche, plutôt qu'une dépublication supposée.
   */
  async unpublish(
    account: ActiveAccount,
    publishedId: string,
  ): Promise<PublishedStrategy> {
    if (!isPublishedStrategyId(publishedId)) {
      throw unknownPublishedStrategy(publishedId);
    }

    const result = await this.publishedModel
      .updateMany(
        { publishedId, unpublishedAt: null },
        { $set: { unpublishedAt: new Date() } },
      )
      .exec();

    const latest = await this.publishedModel
      .findOne({ publishedId })
      .sort({ version: -1 })
      .lean<PublishedStrategyVersion>()
      .exec();
    if (latest === null) throw unknownPublishedStrategy(publishedId);

    if (result.modifiedCount > 0) {
      this.logger.log(
        `Strategy unpublished: ${publishedId} "${latest.name}" by ${latest.author}, ` +
          `withdrawn by account ${account.username} (${account.id}).`,
      );
    }
    return toPublishedStrategy(latest, account.id);
  }

  /** Retire toutes les publications d'un compte : la suppression d'un utilisateur. */
  async removeAllOf(authorId: string): Promise<number> {
    const result = await this.publishedModel.deleteMany({ authorId }).exec();
    return result.deletedCount;
  }

  private latestOfSource(
    authorId: string,
    sourceStrategyId: string,
  ): Promise<PublishedStrategyVersion | null> {
    return this.publishedModel
      .findOne({ authorId, sourceStrategyId })
      .sort({ version: -1 })
      .lean<PublishedStrategyVersion>()
      .exec();
  }

  /** La dernière version, si elle copie déjà cette version du document et que la fiche est publiée. */
  private replayOf(
    latest: PublishedStrategyVersion | null,
    sourceVersion: number,
    viewerId: string,
  ): PublishOutcome | null {
    if (
      latest === null ||
      latest.sourceVersion !== sourceVersion ||
      latest.unpublishedAt !== null
    ) {
      return null;
    }
    return {
      published: toPublishedStrategy(latest, viewerId),
      created: false,
    };
  }
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}
