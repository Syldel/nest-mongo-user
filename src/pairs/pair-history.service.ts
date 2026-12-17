import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  botPairOf,
  MAX_PAIR_HISTORY_DECISIONS,
  readPairHistoryQuery,
  type ExchangeSwitchRecord,
  type PairHistory,
  type PairHistoryVersion,
  type StoredBotDecision,
} from '@syldel/trading-shared-types';
import { Pair } from './pair.schema';
import { PairVersion } from './pair-version.schema';
import { ExchangeSwitchEntry } from './exchange-switch.schema';
import { BotDecisionEntry } from './bot-decision.schema';
import {
  invalidPairHistoryQuery,
  pairNotFound,
  tooManyDecisions,
} from './pair-errors';
import { toPairRecord } from './trading-settings-assembly';

/**
 * L'historique d'une paire sur une fenêtre (étape 5a) : ses versions, les
 * changements de l'interrupteur de son exchange, et les décisions du bot.
 * Le contrat et ce qu'il ne dit pas : `PairHistory`, dans
 * `@syldel/trading-shared-types` (`pair-history.ts`).
 *
 * Une lecture seule, qui **n'interprète rien** : une version manquante ou un
 * historique qui commence après `from` se voient dans les données, et c'est
 * la revue du bot qui les nomme.
 */
@Injectable()
export class PairHistoryService {
  constructor(
    @InjectModel(Pair.name) private readonly pairModel: Model<Pair>,
    @InjectModel(PairVersion.name)
    private readonly versionModel: Model<PairVersion>,
    @InjectModel(ExchangeSwitchEntry.name)
    private readonly switchModel: Model<ExchangeSwitchEntry>,
    @InjectModel(BotDecisionEntry.name)
    private readonly decisionModel: Model<BotDecisionEntry>,
  ) {}

  async read(raw: unknown): Promise<PairHistory> {
    const reading = readPairHistoryQuery(raw);
    if (reading.query === null) throw invalidPairHistoryQuery(reading.issues);
    const { ownerId, pairId, from, to } = reading.query;
    const start = new Date(from);
    const end = new Date(to);

    // Une période `[storedAt, validTo)` croise `[from, to)` quand elle commence
    // avant `to` et finit après `from`.
    //
    // ⚠️ Le tri par numéro ne se prouve pas par un test : l'index
    // `owner_pair_version` rend déjà les versions dans cet ordre (mutation du
    // 2026-12-17, aucun test ne tombe sans lui). Il reste, parce que MongoDB ne
    // garantit aucun ordre sans `sort`, et qu'il ne coûte rien sur cet index.
    const [current, archived] = await Promise.all([
      this.pairModel.findOne({ ownerId, pairId }).lean<Pair>().exec(),
      this.versionModel
        .find({
          ownerId,
          pairId,
          storedAt: { $lt: end },
          validTo: { $gt: start },
        })
        .sort({ version: 1 })
        .lean<PairVersion[]>()
        .exec(),
    ]);

    const exchange =
      current?.exchange ??
      archived[0]?.exchange ??
      (await this.archivedExchangeOf(ownerId, pairId));
    if (exchange === null) throw pairNotFound(pairId);

    const versions: PairHistoryVersion[] = archived.map((version) => ({
      ...botPairOf(toPairRecord(version)),
      validFrom: version.storedAt.getTime(),
      validTo: version.validTo.getTime(),
      endedBy: version.endedBy,
    }));
    // La version courante a sa place après les archivées : toute écriture
    // augmente le numéro, et l'archive ne garde que les versions remplacées.
    if (current !== null && current.storedAt.getTime() < to) {
      versions.push({
        ...botPairOf(toPairRecord(current)),
        validFrom: current.storedAt.getTime(),
        validTo: null,
        endedBy: null,
      });
    }

    const [exchangeSwitches, decisions] = await Promise.all([
      this.switchesOf(ownerId, exchange, start, end),
      this.decisionsOf(ownerId, pairId, from, to),
    ]);

    return {
      ownerId,
      pairId,
      exchange,
      from,
      to,
      versions,
      exchangeSwitches,
      decisions,
    };
  }

  /** L'exchange d'une paire supprimée dont aucune version ne croise la fenêtre ; `null` si elle n'a jamais existé. */
  private async archivedExchangeOf(
    ownerId: string,
    pairId: string,
  ): Promise<string | null> {
    const any = await this.versionModel
      .findOne({ ownerId, pairId })
      .select('exchange')
      .lean<{ exchange: string }>()
      .exec();
    return any?.exchange ?? null;
  }

  /**
   * Les changements de la fenêtre, précédés du dernier d'avant `from` : c'est
   * lui qui dit l'état de l'interrupteur au début de la fenêtre.
   */
  private async switchesOf(
    ownerId: string,
    exchange: string,
    start: Date,
    end: Date,
  ): Promise<ExchangeSwitchRecord[]> {
    const [before, within] = await Promise.all([
      this.switchModel
        .findOne({ ownerId, exchange, at: { $lt: start } })
        .sort({ at: -1 })
        .lean<ExchangeSwitchEntry>()
        .exec(),
      this.switchModel
        .find({ ownerId, exchange, at: { $gte: start, $lt: end } })
        .sort({ at: 1 })
        .lean<ExchangeSwitchEntry[]>()
        .exec(),
    ]);
    return [...(before === null ? [] : [before]), ...within].map((entry) => ({
      from: entry.from ?? null,
      to: entry.to,
      at: entry.at.getTime(),
    }));
  }

  /**
   * Les décisions dont la bougie tombe dans `[from, to)`, la sortie d'un
   * retournement avant son entrée (même bougie, `sentAt` croissant). Une de
   * plus que la borne est lue pour savoir qu'elle est dépassée : la lecture
   * est alors refusée, jamais coupée.
   */
  private async decisionsOf(
    ownerId: string,
    pairId: string,
    from: number,
    to: number,
  ): Promise<StoredBotDecision[]> {
    const entries = await this.decisionModel
      .find({ ownerId, pairId, decisionCandleTime: { $gte: from, $lt: to } })
      .sort({ decisionCandleTime: 1, sentAt: 1 })
      .limit(MAX_PAIR_HISTORY_DECISIONS + 1)
      .lean<BotDecisionEntry[]>()
      .exec();
    if (entries.length > MAX_PAIR_HISTORY_DECISIONS) throw tooManyDecisions();
    return entries.map(toStoredDecision);
  }
}

/**
 * Recopiée champ à champ, comme `toPairRecord` : rien d'autre qu'un document
 * lu pourrait porter (`_id`) n'atteint la réponse. `cause`, `trace` et
 * `orders` repartent tels que rangés : `checkBotDecisionBatch` les a
 * contrôlés à l'écriture, et le bot, qui les a produits, les relit.
 */
function toStoredDecision(entry: BotDecisionEntry): StoredBotDecision {
  return {
    id: entry.decisionId,
    ownerId: entry.ownerId,
    pairId: entry.pairId,
    pairVersion: entry.pairVersion,
    coin: entry.coin,
    interval: entry.interval,
    action: entry.action,
    side: entry.side,
    decisionCandleTime: entry.decisionCandleTime,
    sentAt: entry.sentAt,
    cause: entry.cause,
    trace: entry.trace,
    orders: entry.orders,
    filledBase: entry.filledBase,
    fullyFilled: entry.fullyFilled,
    sharedTypesVersion: entry.sharedTypesVersion,
    receivedAt: entry.receivedAt.getTime(),
  } as StoredBotDecision;
}
