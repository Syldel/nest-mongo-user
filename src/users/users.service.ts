import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from './user.schema';
import type { AgentInfo, AgentKey } from './agent-key';
import type { AccountRole } from '../auth/permissions/account-roles';

export type SafeUser = Omit<User, 'password' | 'agentKey' | 'roles'>;

@Injectable()
export class UsersService {
  constructor(@InjectModel(User.name) private userModel: Model<User>) {}

  async create(data: Partial<User>): Promise<SafeUser> {
    const newUser = new this.userModel(data);
    const user = await newUser.save();

    // `select: false` ne vaut que pour les requêtes : le document qu'on vient
    // d'enregistrer porte encore ces champs, et `roles` (étape 5d) ne sort pas.
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const {
      password: _p,
      agentKey: _ak,
      roles: _r,
      ...safeUser
    } = user.toObject();
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return safeUser as unknown as SafeUser;
  }

  async deleteByWallet(walletAddress: string) {
    return this.userModel.deleteOne({ walletAddress }).exec();
  }

  async findOneByWallet(walletAddress: string): Promise<User | null> {
    return this.userModel.findOne({ walletAddress }).select('-agentKey').exec();
  }

  async findOneByWalletForAuth(walletAddress: string): Promise<User | null> {
    return this.userModel.findOne({ walletAddress }).select('+password').exec();
  }

  async findOneByUsername(username: string): Promise<User | null> {
    return this.userModel.findOne({ username }).select('-agentKey').exec();
  }

  async findOneByUsernameForAuth(username: string): Promise<User | null> {
    return this.userModel.findOne({ username }).select('+password').exec();
  }

  async findById(id: string): Promise<User | null> {
    return this.userModel.findById(id).select('-password -agentKey').exec();
  }

  async findByIdForAuth(userId: string): Promise<User | null> {
    return this.userModel.findById(userId).select('+password').exec();
  }

  async findAll() {
    return this.userModel.find().select('-password -agentKey').exec();
  }

  async findByIdWithAgentKey(id: string): Promise<User | null> {
    // La clé et ses données publiques : le gateway refuse de signer sans
    // l'expiration et l'adresse déclarées.
    return this.userModel.findById(id).select('agentKey agent').exec();
  }

  /** Les rôles du compte, pour `set-roles` : `roles` ne sort que nommé. */
  async findRoles(userId: string): Promise<unknown> {
    const user = await this.userModel
      .findById(userId)
      .select('roles')
      .lean<{ roles?: unknown }>()
      .exec();
    return user?.roles;
  }

  /**
   * Remplace les rôles du compte (`set-roles` seulement, jamais une route).
   * `runValidators` : sans lui, une mise à jour ne passe pas l'`enum` du
   * schéma, et un rôle mal orthographié serait rangé — sans donner aucun droit,
   * mais sans que rien ne le dise au moment où on l'écrit.
   */
  async setRoles(userId: string, roles: AccountRole[]): Promise<void> {
    const updated = await this.userModel
      .findByIdAndUpdate(userId, { $set: { roles } }, { runValidators: true })
      .select('roles')
      .lean()
      .exec();
    if (updated === null) throw new Error(`No account ${userId}`);
  }

  /**
   * La clé et ses données publiques en une seule mise à jour : une clé neuve
   * avec l'expiration de l'ancienne ferait refuser ou laisser passer à tort.
   */
  async updateAgentKey(userId: string, agentKey: AgentKey, agent: AgentInfo) {
    return this.userModel.findByIdAndUpdate(userId, {
      $set: { agentKey, agent },
    });
  }
}
