import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Subject, Subscription } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { ChangeStream, ChangeStreamDocument } from 'mongodb';
import { User } from '../users/user.schema';
import { Pair } from '../pairs/pair.schema';
import { WebhookService } from '../webhook/webhook.service';

/**
 * Une collection surveillée, et les opérations qui doivent resynchroniser le
 * bot.
 *
 * ⚠️ Les suppressions de **paires** en font partie, à la différence de celles
 * de comptes : une paire supprimée que le bot n'apprend qu'à la
 * synchronisation suivante continuerait d'être tradée jusque-là.
 */
interface WatchedCollection {
  label: string;
  model: Model<unknown>;
  operations: readonly ChangeStreamDocument['operationType'][];
}

@Injectable()
export class MongoWatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MongoWatcherService.name);
  private readonly syncSubject = new Subject<void>();
  private syncSubscription: Subscription;
  private readonly changeStreams = new Map<string, ChangeStream>();
  private readonly restartTimers = new Set<NodeJS.Timeout>();
  private shuttingDown = false;
  private readonly watched: WatchedCollection[];

  constructor(
    @InjectModel(User.name) userModel: Model<User>,
    @InjectModel(Pair.name) pairModel: Model<Pair>,
    private readonly webhookService: WebhookService,
  ) {
    this.watched = [
      {
        label: 'users',
        model: userModel as Model<unknown>,
        operations: ['insert', 'update', 'replace'],
      },
      {
        label: 'pairs',
        model: pairModel as Model<unknown>,
        operations: ['insert', 'update', 'replace', 'delete'],
      },
    ];
  }

  onModuleInit() {
    this.syncSubscription = this.syncSubject
      .pipe(debounceTime(3000))
      .subscribe(() => {
        this.logger.log(
          '\uf021 Debounced sync triggered after database changes.',
        );
        this.webhookService.notifyAll();
      });

    for (const collection of this.watched) this.startWatching(collection);
  }

  private startWatching(collection: WatchedCollection) {
    this.logger.log(
      `\uf002 Starting MongoDB Change Stream on "${collection.label}" collection...`,
    );

    const changeStream: ChangeStream = collection.model.watch([]);
    this.changeStreams.set(collection.label, changeStream);

    changeStream.on('change', (change: ChangeStreamDocument) => {
      if (collection.operations.includes(change.operationType)) {
        this.logger.debug(
          `[DB Change] ${collection.label}: ${change.operationType}`,
        );
        this.syncSubject.next();
      }
    });

    /**
     * Un flux en erreur est remplacé **une fois**. Mesuré le 2026-12-01 dans
     * les tests e2e : un flux fermé lève une erreur par changement déjà en
     * route (« ChangeStream is closed »), trente-deux d'un coup. Chacune
     * programmait une relance, donc autant de flux en double — et, après
     * l'arrêt du service, des flux rouverts sur une application fermée.
     */
    changeStream.on('error', (err) => {
      if (
        this.shuttingDown ||
        this.changeStreams.get(collection.label) !== changeStream
      ) {
        return;
      }
      this.changeStreams.delete(collection.label);
      this.logger.error(
        `❌ MongoDB Change Stream Error on "${collection.label}":`,
        err,
      );
      void changeStream.close().catch(() => undefined);
      const timer = setTimeout(() => {
        this.restartTimers.delete(timer);
        if (!this.shuttingDown) this.startWatching(collection);
      }, 10000);
      this.restartTimers.add(timer);
    });
  }

  async onModuleDestroy() {
    this.shuttingDown = true;
    for (const timer of this.restartTimers) clearTimeout(timer);
    this.restartTimers.clear();

    this.logger.log('\uf1e6 Shutting down MongoDB Watcher...');

    if (this.syncSubscription) {
      this.syncSubscription.unsubscribe();
    }

    for (const [label, changeStream] of this.changeStreams) {
      try {
        await changeStream.close();
        this.logger.log(`✅ MongoDB Change Stream on "${label}" closed.`);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `❌ Error closing Change Stream on "${label}": ${msg}`,
        );
      }
    }
  }
}
