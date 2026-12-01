import { Body, Controller, Param, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { ExchangeSwitchState } from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth/auth.guard';
import { PairsService } from './pairs.service';

/** L'interrupteur d'un exchange du compte, seul réglage qui reste dans `tradingSettings`. */
@Controller('exchanges')
@UseGuards(AuthGuard)
export class ExchangesController {
  constructor(private readonly pairsService: PairsService) {}

  @Patch(':exchange')
  setEnabled(
    @Req() req: Request,
    @Param('exchange') exchange: string,
    @Body() body: unknown,
  ): Promise<ExchangeSwitchState> {
    return this.pairsService.setExchangeEnabled(req.user!.id, exchange, body);
  }
}
