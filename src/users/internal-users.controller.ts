import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
} from '@nestjs/common';
import { readStoredAgent, readStoredAgentKey } from './agent-key';
import { UsersService } from './users.service';
import { PairsService } from '../pairs/pairs.service';
import { StrategiesService } from '../strategies/strategies.service';
import { MarketplaceService } from '../strategies/marketplace.service';
import { ChartsService } from '../charts/charts.service';
import { ServiceAccess } from '../auth/service-access.decorator';

@Controller('internal/users')
export class InternalUsersController {
  constructor(
    private usersService: UsersService,
    private pairsService: PairsService,
    private strategiesService: StrategiesService,
    private marketplaceService: MarketplaceService,
    private chartsService: ChartsService,
  ) {}

  /**
   * Ce que le bot lit avant chaque passage : les comptes, leurs paires
   * assemblées dans `tradingSettings`, chacune avec son `id` et sa `version`
   * depuis le 2026-12-10 (`BotPair`, trading-shared-types 0.49.0). Refusé en
   * entier (`409 PAIRS_NOT_MIGRATED`) tant qu'un compte garde des paires à
   * l'ancien emplacement : voir `PairsService.viewsOf`.
   */
  @ServiceAccess('users:read')
  @Get()
  async findAllUsers() {
    return this.pairsService.viewsOf(await this.usersService.findAll());
  }

  @ServiceAccess('users:write')
  @Delete('by-wallet/:wallet')
  async deleteByWallet(@Param('wallet') wallet: string) {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException(
        'Deletion by wallet is disabled in production',
      );
    }
    // Les paires, la bibliothèque, les publications et les charts d'abord : un
    // compte supprimé n'en laisse pas d'orphelins, que plus aucun jeton
    // n'atteindrait mais que les collections garderaient. Bibliothèque et
    // charts partent entiers, traces comprises : plus aucun appareil n'a à
    // apprendre une suppression.
    // Les copies que d'autres ont importées restent les leurs.
    const user = await this.usersService.findOneByWallet(wallet);
    if (user !== null) {
      await this.pairsService.removeAllOf(String(user._id));
      await this.strategiesService.removeAllOf(String(user._id));
      await this.marketplaceService.removeAllOf(String(user._id));
      await this.chartsService.removeAllOf(String(user._id));
    }
    return this.usersService.deleteByWallet(wallet);
  }

  @ServiceAccess('users:read', 'users:agentKey')
  @Get(':userId/agent-credentials')
  async getAgentCredentials(@Param('userId') userId: string) {
    const user = await this.usersService.findByIdWithAgentKey(userId);

    // Un objet JSON et non la chaîne nue : Nest renverrait une chaîne en
    // text/html, et le gateway lit `response.json()`. `agent` vaut `null`
    // plutôt qu'être absent : le gateway distingue « aucune donnée » d'une
    // réponse tronquée, et refuse de signer dans les deux cas.
    return {
      agentKey: readStoredAgentKey(user?.agentKey),
      agent: readStoredAgent(user?.agent),
    };
  }
}
