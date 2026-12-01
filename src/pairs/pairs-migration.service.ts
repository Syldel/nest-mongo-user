import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import type { Connection, Model } from 'mongoose';
import { User } from '../users/user.schema';
import { Pair } from './pair.schema';
import { planPairsMigration, type PairsMigrationPlan } from './pairs-migration';

export interface PairsMigrationOutcome {
  plan: PairsMigrationPlan;
  /** `applied` : écrit ; `planned` : à blanc ; `refused` : rien écrit, voir `plan.refusals`. */
  status: 'applied' | 'planned' | 'refused' | 'nothing';
}

/**
 * Applique la migration décrite dans `pairs-migration.ts`, compte par compte,
 * chacun dans sa transaction : les paires insérées et la clé `pairs` retirée
 * réussissent ou échouent ensemble.
 *
 * Le retrait est conditionné sur `tradingSettings` **tel qu'il a été lu** : si
 * le compte a changé entre la lecture et l'écriture, la transaction est
 * annulée et le compte rapporté, au lieu d'effacer ce qui vient d'être écrit.
 */
@Injectable()
export class PairsMigrationService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Pair.name) private readonly pairModel: Model<Pair>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {}

  async run(apply: boolean): Promise<PairsMigrationOutcome[]> {
    const users = await this.userModel
      .find({})
      .select('username tradingSettings')
      .sort({ _id: 1 })
      .lean<{ _id: unknown; username: string; tradingSettings?: unknown }[]>()
      .exec();

    const outcomes: PairsMigrationOutcome[] = [];
    for (const user of users) {
      const userId = String(user._id);
      const existing = await this.pairModel
        .find({ ownerId: userId })
        .select('exchange name')
        .lean<{ exchange: string; name: string }[]>()
        .exec();
      const plan = planPairsMigration(
        {
          userId,
          username: user.username,
          tradingSettings: user.tradingSettings,
        },
        new Set(existing.map((pair) => `${pair.exchange}/${pair.name}`)),
      );

      if (plan.refusals.length > 0) {
        outcomes.push({ plan, status: 'refused' });
      } else if (plan.emptiedExchanges.length === 0) {
        outcomes.push({ plan, status: 'nothing' });
      } else if (!apply) {
        outcomes.push({ plan, status: 'planned' });
      } else {
        await this.applyPlan(plan, user.tradingSettings);
        outcomes.push({ plan, status: 'applied' });
      }
    }
    return outcomes;
  }

  private async applyPlan(
    plan: PairsMigrationPlan,
    readSettings: unknown,
  ): Promise<void> {
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        // Une milliseconde d'écart par paire : l'ordre de `tradingSettings`
        // devient l'ordre de création, celui dans lequel tout le monde lit.
        const base = Date.now();
        const storedAt = new Date(base);
        const documents = plan.moves.map(({ exchange, pair }, index) => ({
          ...pair,
          pairId: `pr_${randomBytes(12).toString('hex')}`,
          ownerId: plan.userId,
          exchange,
          version: 1,
          createdAt: new Date(base + index),
          storedAt,
        }));
        if (documents.length > 0) {
          await this.pairModel.insertMany(documents, { session });
        }

        const unset = Object.fromEntries(
          plan.emptiedExchanges.map((exchange) => [
            `tradingSettings.${exchange}.pairs`,
            '',
          ]),
        );
        const result = await this.userModel.updateOne(
          {
            _id: plan.userId,
            tradingSettings: readSettings as Record<string, unknown>,
          },
          { $unset: unset },
          { session },
        );
        if (result.matchedCount !== 1) {
          throw new Error(
            `${plan.username}: tradingSettings changed during the migration, nothing was written. Run it again.`,
          );
        }
      });
    } finally {
      await session.endSession();
    }
  }
}
