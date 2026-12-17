import { Controller, Get, Query } from '@nestjs/common';
import type { PairHistory } from '@syldel/trading-shared-types';
import { ServiceAccess } from '../auth/service-access.decorator';
import { PairHistoryService } from './pair-history.service';

/**
 * `GET /internal/pair-history` (`PAIR_HISTORY_ROUTE`) : le bot y relit, pour
 * une paire et une fenêtre, ce que nous seuls savons — versions, interrupteur
 * de l'exchange, décisions —, pour la revue de l'étape 5b. Un scope à part
 * (`history:read`, `PAIR_HISTORY_SCOPE`) : il lit et n'écrit rien, et le
 * jeton qui écrit les décisions ne lit rien ici. Écrits en clair plutôt
 * qu'importés, comme les autres routes : un décorateur Nest prend sa valeur
 * au chargement du module.
 */
@Controller('internal/pair-history')
export class PairHistoryController {
  constructor(private readonly historyService: PairHistoryService) {}

  @ServiceAccess('history:read')
  @Get()
  read(@Query() query: unknown): Promise<PairHistory> {
    return this.historyService.read(query);
  }
}
