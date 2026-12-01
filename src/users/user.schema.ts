import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';
import {
  ACCOUNT_ROLES,
  type AccountRole,
} from '../auth/permissions/account-roles';

// Un sous-schéma explicite, et non un objet littéral en `type` : chaque champ
// y est requis, donc un `agent` partiel est refusé à l'écriture au lieu d'être
// enregistré sans expiration.
const AgentInfoSchema = new MongooseSchema(
  {
    address: { type: String, required: true, match: /^0x[0-9a-fA-F]{40}$/ },
    name: { type: String, required: true, minlength: 1, maxlength: 16 },
    validUntil: { type: Date, required: true },
    keyUpdatedAt: { type: Date, required: true },
  },
  { _id: false },
);

@Schema({ timestamps: true })
export class User extends Document {
  @Prop({ unique: true, required: true, lowercase: true, trim: true })
  walletAddress: string;

  @Prop({ unique: true, required: true, lowercase: true, trim: true })
  username: string;

  @Prop({ required: true, select: false })
  password: string;

  @Prop({ type: Object, default: {} })
  tradingSettings: Record<string, any>;

  // Un JWE compact depuis crypto-utils 2.0.0, mais le chemin reste `Mixed` :
  // un objet 1.x encore en base doit se lire tel quel pour être refusé en le
  // nommant (voir `readStoredAgentKey`), pas disparaître en `undefined`.
  @Prop({ type: MongooseSchema.Types.Mixed, select: false })
  agentKey?: unknown;

  // Public, à la différence de la clé : `/auth/me` le renvoie au mobile, qui
  // affiche l'expiration. Écrit avec la clé, en une seule mise à jour, par
  // `set-agent-key` seulement. Voir `AgentInfo` et `agent-validity.ts`.
  // Les rôles du compte (étape 5d), écrits par `set-roles` seulement, jamais
  // par une route ; la table rôle → droits est dans `account-roles.ts`.
  // `select: false` : ils ne sortent que nommés dans la projection, donc ni
  // par `/auth/me` (qui rend les droits) ni vers le bot. `enum` : un rôle
  // inconnu est refusé à l'écriture — à condition que la mise à jour demande
  // `runValidators`, ce que fait `UsersService.setRoles`.
  @Prop({
    type: [{ type: String, enum: ACCOUNT_ROLES }],
    default: [],
    select: false,
  })
  roles: AccountRole[];

  @Prop({ type: AgentInfoSchema, required: false })
  agent?: {
    address: string;
    name: string;
    validUntil: Date;
    keyUpdatedAt: Date;
  };
}

export const UserSchema = SchemaFactory.createForClass(User);
