import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  checkBotDecisionBatch,
  type BotDecision,
  type BotDecisionBatch,
  type BotDecisionBatchResult,
} from '@syldel/trading-shared-types';
import { BotDecisionEntry } from './bot-decision.schema';

/** Le code d'erreur de MongoDB pour une clé unique déjà prise. */
const DUPLICATE_KEY = 11000;

/**
 * Range les décisions que le bot envoie (étape 4a). Voir `BotDecisionEntry`.
 *
 * Un envoi fautif est refusé **en entier** (400, avec la liste des anomalies) :
 * le bot ne range pas une partie de ce qu'il croit avoir envoyé. Un `id` déjà
 * rangé n'est pas une faute : c'est un renvoi, compté dans `duplicates`.
 */
@Injectable()
export class BotDecisionsService implements OnModuleInit {
  constructor(
    @InjectModel(BotDecisionEntry.name)
    private readonly decisionModel: Model<BotDecisionEntry>,
  ) {}

  /** L'index unique avant la première écriture : c'est lui qui écarte un doublon. */
  async onModuleInit(): Promise<void> {
    await this.decisionModel.init();
  }

  async store(body: unknown): Promise<BotDecisionBatchResult> {
    const issues = checkBotDecisionBatch(body);
    if (issues.length > 0) {
      throw new BadRequestException({
        code: 'INVALID_BOT_DECISIONS',
        message: issues
          .map((issue) =>
            issue.index === undefined
              ? issue.message
              : `#${issue.index}: ${issue.message}`,
          )
          .join(' '),
        issues,
      });
    }

    const { decisions } = body as BotDecisionBatch;
    const receivedAt = new Date();
    const documents = decisions.map((decision) =>
      toEntry(decision, receivedAt),
    );

    try {
      // `ordered: false` : un doublon n'empêche pas de ranger les suivantes.
      const inserted = await this.decisionModel.insertMany(documents, {
        ordered: false,
      });
      return { stored: inserted.length, duplicates: 0 };
    } catch (error: unknown) {
      const writeErrors = duplicateOnlyWriteErrors(error);
      if (writeErrors === null) throw error;
      return {
        stored: decisions.length - writeErrors,
        duplicates: writeErrors,
      };
    }
  }

  async removeAllOf(ownerId: string): Promise<number> {
    const result = await this.decisionModel.deleteMany({ ownerId }).exec();
    return result.deletedCount;
  }
}

function toEntry(decision: BotDecision, receivedAt: Date): BotDecisionEntry {
  const { id, ...rest } = decision;
  return { ...rest, decisionId: id, receivedAt };
}

/**
 * Le nombre d'écritures refusées si **toutes** l'ont été pour un `id` déjà
 * rangé ; `null` si une seule a échoué pour une autre raison, qui se propage
 * alors en 500 plutôt que d'être comptée comme un renvoi.
 */
function duplicateOnlyWriteErrors(error: unknown): number | null {
  const writeErrors = (error as { writeErrors?: unknown }).writeErrors;
  if (!Array.isArray(writeErrors) || writeErrors.length === 0) return null;
  const allDuplicates = writeErrors.every(
    (writeError: { code?: unknown; err?: { code?: unknown } }) =>
      (writeError.code ?? writeError.err?.code) === DUPLICATE_KEY,
  );
  return allDuplicates ? writeErrors.length : null;
}
