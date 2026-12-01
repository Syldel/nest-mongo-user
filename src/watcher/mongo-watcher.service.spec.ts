import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { Model } from 'mongoose';
import { MongoWatcherService } from './mongo-watcher.service';
import type { WebhookService } from '../webhook/webhook.service';
import type { User } from '../users/user.schema';
import type { Pair } from '../pairs/pair.schema';

/**
 * Le watcher réveille le bot quand ce qu'il lit change. Ses flux sont
 * remplacés ici par des émetteurs : ce qui est éprouvé, c'est ce que le
 * service fait d'un événement, pas Mongo.
 */
type FakeStream = EventEmitter & { close: jest.Mock };

function fakeModel() {
  const streams: FakeStream[] = [];
  const model = {
    watch: jest.fn(() => {
      const stream = Object.assign(new EventEmitter(), {
        close: jest.fn().mockResolvedValue(undefined),
      });
      streams.push(stream);
      return stream;
    }),
  };
  return { model, streams };
}

describe('MongoWatcherService', () => {
  let users: ReturnType<typeof fakeModel>;
  let pairs: ReturnType<typeof fakeModel>;
  let webhook: { notifyAll: jest.Mock };
  let watcher: MongoWatcherService;
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    users = fakeModel();
    pairs = fakeModel();
    webhook = { notifyAll: jest.fn() };
    watcher = new MongoWatcherService(
      users.model as unknown as Model<User>,
      pairs.model as unknown as Model<Pair>,
      webhook as unknown as WebhookService,
    );
    watcher.onModuleInit();
  });

  afterEach(async () => {
    await watcher.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // Une paire supprimée que le bot n'apprendrait qu'à la synchronisation
  // suivante continuerait d'être tradée jusque-là.
  it('wakes the bot when a pair is deleted', () => {
    pairs.streams[0].emit('change', { operationType: 'delete' });
    jest.advanceTimersByTime(3000);
    expect(webhook.notifyAll).toHaveBeenCalledTimes(1);
  });

  it.each(['insert', 'update', 'replace'])(
    'wakes the bot when a pair sees an %s',
    (operationType) => {
      pairs.streams[0].emit('change', { operationType });
      jest.advanceTimersByTime(3000);
      expect(webhook.notifyAll).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps ignoring the deletion of an account, as before', () => {
    users.streams[0].emit('change', { operationType: 'delete' });
    jest.advanceTimersByTime(3000);
    expect(webhook.notifyAll).not.toHaveBeenCalled();
  });

  it('wakes the bot once for a burst of changes', () => {
    users.streams[0].emit('change', { operationType: 'update' });
    pairs.streams[0].emit('change', { operationType: 'insert' });
    pairs.streams[0].emit('change', { operationType: 'update' });
    jest.advanceTimersByTime(3000);
    expect(webhook.notifyAll).toHaveBeenCalledTimes(1);
  });

  it('replaces a failing stream once, whatever the number of errors it raises', () => {
    for (let i = 0; i < 32; i++) {
      pairs.streams[0].emit('error', new Error('ChangeStream is closed'));
    }
    jest.advanceTimersByTime(10_000);

    expect(pairs.model.watch).toHaveBeenCalledTimes(2);
    expect(pairs.streams[0].close).toHaveBeenCalled();
  });

  it('watches the replacement stream like the first', () => {
    pairs.streams[0].emit('error', new Error('network'));
    jest.advanceTimersByTime(10_000);
    pairs.streams[1].emit('change', { operationType: 'delete' });
    jest.advanceTimersByTime(3000);
    expect(webhook.notifyAll).toHaveBeenCalledTimes(1);
  });

  it('neither logs nor reopens a stream once the service is shutting down', async () => {
    await watcher.onModuleDestroy();
    errorLog.mockClear();

    pairs.streams[0].emit('error', new Error('ChangeStream is closed'));
    jest.advanceTimersByTime(10_000);

    expect(pairs.model.watch).toHaveBeenCalledTimes(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('cancels a pending reopening when the service shuts down', async () => {
    pairs.streams[0].emit('error', new Error('network'));
    await watcher.onModuleDestroy();
    jest.advanceTimersByTime(10_000);
    expect(pairs.model.watch).toHaveBeenCalledTimes(1);
  });
});
