import { HttpException, Logger, UnauthorizedException } from '@nestjs/common';
import type { Model, QueryFilter, UpdateQuery } from 'mongoose';

/**
 * ============================================================================
 * UNE COLLECTION DE DOCUMENTS VERSIONNÉS, PAR COMPTE
 *
 * Le mécanisme de la bibliothèque des stratégies (étape 5b), extrait le
 * 2026-12-15 pour servir aussi les charts de la watchlist (étape 2 de
 * `hyperliquid-mobile/docs/watchlist/account-sync.md`) sans recopier ses
 * règles. Un document par (propriétaire, identité), jamais d'historique :
 *
 * - **chaque écriture est une seule opération Mongo** conditionnée sur la
 *   version : deux appareils qui écrivent la même version ne réussissent pas
 *   tous les deux, et le second apprend ce que le premier a rangé ;
 * - **une création** (version attendue 0) est un `insert`, que l'index unique
 *   (propriétaire, identité) refuse si l'identité existe déjà, trace comprise ;
 * - **une suppression laisse une trace**, contenu compris, que l'index TTL de
 *   la collection purge plus tard ; une écriture sur la trace la fait revivre,
 *   et la supprimer à nouveau à sa version la rend telle quelle.
 *
 * Ce qui est propre à une collection reste à son service : son contrat et ses
 * contrôles, ses champs, les mots de ses refus, une condition de plus sur un
 * remplacement (l'origine d'une copie de stratégie). Le propriétaire est le
 * `sub` du jeton ; rien ici ne vérifie qu'il désigne un compte existant —
 * c'est le travail du garde, qui a vérifié la signature.
 * ============================================================================
 */

/** Ce que chaque document rangé porte, quel que soit son contenu. */
export interface VersionedFields {
  ownerId: string;
  /** Incrémentée à chaque écriture acceptée, suppression comprise ; 1 à la première. */
  version: number;
  /** L'instant où le compte a rangé cette version. */
  storedAt: Date;
  /** Une date pour une trace, `null` pour un document vivant — jamais absent, pour l'index TTL. */
  deletedAt: Date | null;
}

/** Ce que le contrat rend de chaque document : sa version, et s'il n'est plus qu'une trace. */
export interface VersionedRecord {
  version: number;
  deletedAt: string | null;
}

export interface VersionedCollectionSetup<
  S extends VersionedFields,
  R extends VersionedRecord,
> {
  model: Model<S>;
  /** Le champ qui porte l'identité d'un document : `strategyId`, la paire d'un chart. */
  idField: keyof S & string;
  /** Les documents d'un compte, traces comprises : une borne contre l'emballement. */
  limit: number;
  toRecord(stored: S): R;
  /** Le journal du service : une suppression s'y écrit sous son nom. */
  logger: Logger;
  /** Le nom d'un document dans le journal : « Strategy ». */
  label: string;
  /** Ce que le journal d'une suppression dit du document, après le compte. */
  describe(stored: S): string;
  /** `409 STALE_VERSION`, avec ce que le compte range (`null` : rien sous cette identité). */
  stale(current: R | null): HttpException;
  /** `409` : la collection du compte est pleine. */
  full(): HttpException;
}

/** Ce qu'un remplacement change, en plus de la version, de `storedAt` et de la trace qu'il fait revivre. */
export interface Replacement<S, R> {
  set: Partial<S>;
  /** Les champs facultatifs absents du document : retirés, pas conservés de la version d'avant. */
  unset?: readonly string[];
  /** Des conditions de plus, vérifiées dans la même opération que la version. */
  conditions?: Record<string, unknown>;
  /**
   * Un remplacement refusé alors que le compte est **à la version attendue** :
   * seule une condition de plus a pu échouer. Le refus qui la nomme, ou `null`
   * pour le conflit ordinaire.
   */
  explainAtVersion?(current: R): HttpException | null;
}

export class VersionedDocumentStore<
  S extends VersionedFields,
  R extends VersionedRecord,
> {
  constructor(private readonly setup: VersionedCollectionSetup<S, R>) {}

  /** Un jeton sans `sub` ne désigne aucun propriétaire : refusé avant toute requête. */
  requireOwner(ownerId: string | undefined): string {
    if (typeof ownerId !== 'string' || ownerId.trim() === '') {
      throw new UnauthorizedException('Invalid token');
    }
    return ownerId;
  }

  /** Tous les documents du compte, traces comprises, dans l'ordre où le compte les a reçus. */
  async list(owner: string): Promise<R[]> {
    const stored = await this.setup.model
      .find(this.ownedBy(owner))
      .sort({ _id: 1 })
      .lean<S[]>()
      .exec();
    return stored.map((one) => this.setup.toRecord(one));
  }

  /** Ce que le compte tient sous cette identité, trace comprise, ou `null`. */
  async find(owner: string, id: string): Promise<R | null> {
    const stored = await this.setup.model
      .findOne(this.ownedBy(owner, id))
      .lean<S>()
      .exec();
    return stored === null ? null : this.setup.toRecord(stored);
  }

  /**
   * Une création, à la version 1. Deux appareils qui créent la même identité :
   * le second apprend ce que le premier a rangé (`409 STALE_VERSION`), au lieu
   * de l'écraser.
   *
   * La limite est une borne contre l'emballement, pas une garantie : deux
   * créations simultanées à la limite moins un la dépassent d'un. Les traces
   * comptent, et la purge les retire au bout de leur délai.
   */
  async create(owner: string, id: string, fields: Partial<S>): Promise<R> {
    if ((await this.countOf(owner)) >= this.setup.limit) {
      // Une identité déjà rangée n'est pas une création : son conflit passe
      // avant la limite, qui ne la concerne pas.
      const current = await this.find(owner, id);
      if (current !== null) throw this.setup.stale(current);
      throw this.setup.full();
    }
    const created = await this.insertAtVersionOne(owner, id, fields);
    if (created !== null) return created;
    throw this.setup.stale(await this.find(owner, id));
  }

  /**
   * Une insertion à la version 1 qui rend `null` si l'identité est déjà prise —
   * une autre requête passée entre la lecture de l'appelant et elle : à lui de
   * relire et de juger, rejeu ou conflit. La limite s'applique, sans exception.
   */
  async insertIfAbsent(
    owner: string,
    id: string,
    fields: Partial<S>,
  ): Promise<R | null> {
    if ((await this.countOf(owner)) >= this.setup.limit)
      throw this.setup.full();
    return this.insertAtVersionOne(owner, id, fields);
  }

  /**
   * Un remplacement à la version attendue, qui fait revivre une trace. Le
   * document entier remplace le précédent. Refusé (`409 STALE_VERSION`, ou ce
   * que `explainAtVersion` dit) si le compte range une autre version, ou plus
   * rien.
   */
  async replace(
    owner: string,
    id: string,
    expectedVersion: number,
    replacement: Replacement<S, R>,
  ): Promise<R> {
    const update: UpdateQuery<S> = {
      $set: { ...replacement.set, storedAt: new Date(), deletedAt: null },
      $inc: { version: 1 },
    };
    const unset = replacement.unset ?? [];
    if (unset.length > 0) {
      update.$unset = Object.fromEntries(
        unset.map((field) => [field, '']),
      ) as UpdateQuery<S>['$unset'];
    }
    const filter = {
      ...this.ownedBy(owner, id),
      version: expectedVersion,
      ...replacement.conditions,
    } as QueryFilter<S>;

    const updated = await this.setup.model
      .findOneAndUpdate(filter, update, { returnDocument: 'after' })
      .lean<S>()
      .exec();
    if (updated !== null) return this.setup.toRecord(updated);

    const current = await this.find(owner, id);
    if (current !== null && current.version === expectedVersion) {
      const refusal = replacement.explainAtVersion?.(current) ?? null;
      if (refusal !== null) throw refusal;
    }
    throw this.setup.stale(current);
  }

  /**
   * Marque le document au lieu de l'effacer. La trace garde le contenu, et
   * l'index TTL l'efface plus tard. Supprimer une trace à sa version la rend
   * telle quelle : une suppression rejouée après une coupure ne fait pas monter
   * la version.
   */
  async remove(owner: string, id: string, expectedVersion: number): Promise<R> {
    const now = new Date();
    const trace = await this.setup.model
      .findOneAndUpdate(
        {
          ...this.ownedBy(owner, id),
          version: expectedVersion,
          deletedAt: null,
        } as QueryFilter<S>,
        {
          $set: { deletedAt: now, storedAt: now },
          $inc: { version: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean<S>()
      .exec();

    if (trace !== null) {
      this.setup.logger.log(
        `${this.setup.label} deleted: account ${owner}, ${this.setup.describe(trace)}, ` +
          `trace version ${trace.version}, purged after ${now.toISOString()} + retention.`,
      );
      return this.setup.toRecord(trace);
    }

    const current = await this.find(owner, id);
    if (
      current !== null &&
      current.deletedAt !== null &&
      current.version === expectedVersion
    ) {
      return current;
    }
    throw this.setup.stale(current);
  }

  /** Retire tous les documents d'un compte, traces comprises : la suppression d'un utilisateur. */
  async removeAllOf(owner: string): Promise<number> {
    const result = await this.setup.model
      .deleteMany(this.ownedBy(owner))
      .exec();
    return result.deletedCount;
  }

  private countOf(owner: string): Promise<number> {
    return this.setup.model.countDocuments(this.ownedBy(owner)).exec();
  }

  private async insertAtVersionOne(
    owner: string,
    id: string,
    fields: Partial<S>,
  ): Promise<R | null> {
    try {
      const created = await this.setup.model.create({
        ...fields,
        [this.setup.idField]: id,
        ownerId: owner,
        version: 1,
        storedAt: new Date(),
        deletedAt: null,
      });
      return this.setup.toRecord(created.toObject<S>());
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      return null;
    }
  }

  /** Le filtre d'un compte, ou d'un de ses documents. */
  private ownedBy(owner: string, id?: string): QueryFilter<S> {
    return id === undefined
      ? { ownerId: owner }
      : { ownerId: owner, [this.setup.idField]: id };
  }
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}
