import { Body, Controller, Post } from '@nestjs/common';
import type { BotDecisionBatchResult } from '@syldel/trading-shared-types';
import { ServiceAccess } from '../auth/service-access.decorator';
import { BotDecisionsService } from './bot-decisions.service';

/**
 * `POST /internal/bot-decisions` (`BOT_DECISIONS_ROUTE`) : le bot y envoie ses
 * décisions réelles, par lots. Un scope à part (`decisions:write`,
 * `BOT_DECISIONS_SCOPE`) : le jeton qui lit les comptes ne peut pas écrire ici,
 * et celui-ci ne lit rien. Écrits en clair plutôt qu'importés, comme les autres
 * routes : un décorateur Nest prend sa valeur au chargement du module.
 */
@Controller('internal/bot-decisions')
export class BotDecisionsController {
  constructor(private readonly decisionsService: BotDecisionsService) {}

  @ServiceAccess('decisions:write')
  @Post()
  store(@Body() body: unknown): Promise<BotDecisionBatchResult> {
    return this.decisionsService.store(body);
  }
}
