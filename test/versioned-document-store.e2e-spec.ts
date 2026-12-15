import {
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createConnection,
  Schema,
  type Connection,
  type Model,
} from 'mongoose';
import {
  VersionedDocumentStore,
  type VersionedFields,
  type VersionedRecord,
} from '../src/versioned-documents/versioned-document-store';

/**
 * Le magasin commun des documents versionnés, sur un vrai `mongod` (celui en
 * mémoire des e2e), et sur une collection d'essai qui n'est pas la bibliothèque
 * : il ne doit dépendre de rien de ce qui est propre aux stratégies. La
 * bibliothèque l'éprouve par `strategies.e2e-spec.ts` ; ici, ce que cette suite
 * ne couvrait pas (mesuré par mutation le 2026-12-15) — la limite, l'ordre de
 * la liste, un jeton sans sujet — et ce qu'une autre collection en attend : son
 * propre champ d'identité.
 */

interface StoredNote extends VersionedFields {
  noteId: string;
  text: string;
  label?: string;
}

interface NoteRecord extends VersionedRecord {
  id: string;
  text: string;
  label?: string;
}

const NoteSchema = new Schema<StoredNote>(
  {
    noteId: { type: String, required: true },
    ownerId: { type: String, required: true },
    text: { type: String, required: true },
    label: { type: String },
    version: { type: Number, required: true },
    storedAt: { type: Date, required: true },
    deletedAt: { type: Date, default: null },
  },
  { collection: 'notes', versionKey: false },
);
NoteSchema.index(
  { ownerId: 1, noteId: 1 },
  { unique: true, name: 'owner_note_id' },
);

const LIMIT = 3;

describe('VersionedDocumentStore (e2e)', () => {
  let connection: Connection;
  let model: Model<StoredNote>;
  let store: VersionedDocumentStore<StoredNote, NoteRecord>;
  const logged: string[] = [];

  let counter = 0;
  const owner = () => `notes-e2e-${Date.now()}-${(counter += 1)}`;

  beforeAll(async () => {
    // Sur le `mongod` en mémoire seulement :
    // `test/setup/in-memory-database-only.ts` l'a vérifié.
    connection = await createConnection(process.env.MONGO_URI!, {
      dbName: 'versioned-store-test',
    }).asPromise();
    model = connection.model<StoredNote>('Note', NoteSchema);
    await model.init();

    const logger = new Logger('NotesService');
    jest.spyOn(logger, 'log').mockImplementation((message: string) => {
      logged.push(message);
    });

    store = new VersionedDocumentStore<StoredNote, NoteRecord>({
      model,
      idField: 'noteId',
      limit: LIMIT,
      toRecord: (stored) => ({
        id: stored.noteId,
        text: stored.text,
        ...(stored.label !== undefined && stored.label !== null
          ? { label: stored.label }
          : {}),
        version: stored.version,
        deletedAt: stored.deletedAt ? stored.deletedAt.toISOString() : null,
      }),
      logger,
      label: 'Note',
      describe: (stored) => `id ${stored.noteId}`,
      stale: (current) =>
        new ConflictException({ code: 'STALE_VERSION', current }),
      full: () => new ConflictException({ code: 'NOTES_FULL' }),
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** Le corps d'un refus, pour lire son code et ce que le compte range. */
  async function refusal(
    promise: Promise<unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof ConflictException)
        return error.getResponse() as Record<string, unknown>;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  describe('creating', () => {
    it('stores a new document at version 1, under its own identity field', async () => {
      const account = owner();
      const created = await store.create(account, 'a', { text: 'first' });

      expect(created).toEqual({
        id: 'a',
        text: 'first',
        version: 1,
        deletedAt: null,
      });
      expect(
        await model.countDocuments({ ownerId: account, noteId: 'a' }),
      ).toBe(1);
    });

    // Deux appareils qui créent la même identité : le second apprend ce que le
    // premier a rangé.
    it('answers a second creation of the same identity with what the account holds', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'first' });

      expect(
        await refusal(store.create(account, 'a', { text: 'second' })),
      ).toMatchObject({
        code: 'STALE_VERSION',
        current: { id: 'a', text: 'first', version: 1 },
      });
    });

    it('refuses a new document past the limit, traces included', async () => {
      const account = owner();
      for (const id of ['a', 'b', 'c'])
        await store.create(account, id, { text: id });
      await store.remove(account, 'a', 1);

      expect(await refusal(store.create(account, 'd', { text: 'd' }))).toEqual({
        code: 'NOTES_FULL',
      });
    });

    // Une identité déjà rangée n'est pas une création : son conflit passe avant
    // la limite.
    it('answers an identity already stored with a conflict, even at the limit', async () => {
      const account = owner();
      for (const id of ['a', 'b', 'c'])
        await store.create(account, id, { text: id });

      expect(
        await refusal(store.create(account, 'b', { text: 'again' })),
      ).toMatchObject({
        code: 'STALE_VERSION',
        current: { id: 'b', version: 1 },
      });
    });

    it('inserts only an absent identity, and still within the limit', async () => {
      const account = owner();

      expect(
        await store.insertIfAbsent(account, 'a', { text: 'a' }),
      ).toMatchObject({
        version: 1,
      });
      expect(
        await store.insertIfAbsent(account, 'a', { text: 'again' }),
      ).toBeNull();

      for (const id of ['b', 'c'])
        await store.create(account, id, { text: id });
      expect(
        await refusal(store.insertIfAbsent(account, 'd', { text: 'd' })),
      ).toEqual({
        code: 'NOTES_FULL',
      });
    });
  });

  describe('replacing', () => {
    it('replaces at the expected version, raising it, and refuses any other', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'v1' });

      expect(
        await store.replace(account, 'a', 1, { set: { text: 'v2' } }),
      ).toMatchObject({
        text: 'v2',
        version: 2,
      });
      expect(
        await refusal(store.replace(account, 'a', 1, { set: { text: 'v3' } })),
      ).toMatchObject({
        code: 'STALE_VERSION',
        current: { text: 'v2', version: 2 },
      });
    });

    it('revives a trace written at its version', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'v1' });
      await store.remove(account, 'a', 1);

      expect(
        await store.replace(account, 'a', 2, { set: { text: 'back' } }),
      ).toEqual({
        id: 'a',
        text: 'back',
        version: 3,
        deletedAt: null,
      });
    });

    // Un champ retiré dans l'app est retiré ici, pas conservé de la version
    // d'avant.
    it('removes the optional fields the document no longer has', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'v1', label: 'old' });

      const replaced = await store.replace(account, 'a', 1, {
        set: { text: 'v2' },
        unset: ['label'],
      });

      expect(replaced).not.toHaveProperty('label');
    });

    it('names what failed when only an extra condition fails, at the right version', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'v1', label: 'kept' });
      const named = new ConflictException({ code: 'LABEL_CHANGED' });

      const answer = await refusal(
        store.replace(account, 'a', 1, {
          set: { text: 'v2' },
          conditions: { label: 'other' },
          explainAtVersion: () => named,
        }),
      );

      expect(answer).toEqual({ code: 'LABEL_CHANGED' });
    });

    it('answers a document the account never had with a conflict on nothing', async () => {
      expect(
        await refusal(store.replace(owner(), 'a', 1, { set: { text: 'x' } })),
      ).toEqual({
        code: 'STALE_VERSION',
        current: null,
      });
    });
  });

  describe('removing', () => {
    it('leaves a trace with the content, one version up, and logs it', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'kept' });

      const trace = await store.remove(account, 'a', 1);

      expect(trace).toMatchObject({ id: 'a', text: 'kept', version: 2 });
      expect(trace.deletedAt).not.toBeNull();
      expect(logged.at(-1)).toMatch(
        new RegExp(
          `^Note deleted: account ${account}, id a, trace version 2, purged after `,
        ),
      );
    });

    // Une suppression rejouée après une coupure ne fait pas monter la version.
    it('returns the trace unchanged to a deletion replayed at its version', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'x' });
      const trace = await store.remove(account, 'a', 1);

      expect(await store.remove(account, 'a', 2)).toEqual(trace);
    });

    it('refuses a deletion at a version the account no longer holds', async () => {
      const account = owner();
      await store.create(account, 'a', { text: 'v1' });
      await store.replace(account, 'a', 1, { set: { text: 'v2' } });

      expect(await refusal(store.remove(account, 'a', 1))).toMatchObject({
        code: 'STALE_VERSION',
        current: { version: 2 },
      });
    });
  });

  describe('accounts', () => {
    it('lists in the order the account received the documents, traces included', async () => {
      const account = owner();
      for (const id of ['c', 'a', 'b'])
        await store.create(account, id, { text: id });
      await store.remove(account, 'a', 1);

      expect((await store.list(account)).map((record) => record.id)).toEqual([
        'c',
        'a',
        'b',
      ]);
    });

    it("never sees or removes another account's documents", async () => {
      const mine = owner();
      const theirs = owner();
      await store.create(theirs, 'a', { text: 'theirs' });

      expect(await store.find(mine, 'a')).toBeNull();
      expect(await store.list(mine)).toEqual([]);
      await store.create(mine, 'a', { text: 'mine' });

      expect(await store.removeAllOf(mine)).toBe(1);
      expect(await store.find(theirs, 'a')).toMatchObject({ text: 'theirs' });
    });

    // Un jeton sans `sub` ne désigne aucun propriétaire : refusé avant toute
    // requête.
    it('refuses a token without a subject', () => {
      expect(() => store.requireOwner(undefined)).toThrow(
        UnauthorizedException,
      );
      expect(() => store.requireOwner('  ')).toThrow(UnauthorizedException);
      expect(store.requireOwner('user-1')).toBe('user-1');
    });
  });
});
