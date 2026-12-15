import {
  Body,
  Controller,
  Delete,
  Get,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { ChartLayoutRecord } from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth/auth.guard';
import { ChartsService } from './charts.service';

/**
 * Les charts de la watchlist du compte (étape 4b). Le propriétaire est
 * toujours celui du jeton : aucune route ne prend un compte en paramètre.
 *
 * **La paire voyage dans la requête** (`?coin=`), jamais dans le chemin : une
 * paire spot porte un `/` (`HYPE/USDC`), que des proxys décodent ou refusent
 * dans un chemin (contrat `chart-layout.ts`, mesuré le 2026-12-15). Elle est
 * reçue en `unknown` : un paramètre répété arrive en liste, et le contrat le
 * refuse.
 *
 * Les corps sont contrôlés par le contrat partagé (`checkChartLayoutWrite`),
 * pas par un DTO : l'app applique le même contrôle avant d'envoyer.
 */
@Controller('charts')
@UseGuards(AuthGuard)
export class ChartsController {
  constructor(private readonly chartsService: ChartsService) {}

  @Get()
  list(@Req() req: Request): Promise<ChartLayoutRecord[]> {
    return this.chartsService.list(req.user!.id);
  }

  @Put()
  write(
    @Req() req: Request,
    @Query('coin') coin: unknown,
    @Body() body: unknown,
  ): Promise<ChartLayoutRecord> {
    return this.chartsService.write(req.user!.id, coin, body);
  }

  @Delete()
  remove(
    @Req() req: Request,
    @Query('coin') coin: unknown,
    @Query('expectedVersion') expectedVersion: unknown,
  ): Promise<ChartLayoutRecord> {
    return this.chartsService.remove(req.user!.id, coin, expectedVersion);
  }
}
