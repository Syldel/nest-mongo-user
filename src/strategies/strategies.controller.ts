import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { StrategyLibraryRecord } from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth/auth.guard';
import { StrategiesService } from './strategies.service';

/**
 * La bibliothèque des stratégies du compte (étape 5b). Le propriétaire est
 * toujours celui du jeton : aucune route ne prend un compte en paramètre.
 *
 * Les corps sont reçus en `unknown` et contrôlés par le contrat partagé
 * (`checkStrategyLibraryWrite`), pas par un DTO : l'app applique le même
 * contrôle avant d'envoyer, et un DTO serait une seconde définition du
 * document, libre de diverger.
 */
@Controller('strategies')
@UseGuards(AuthGuard)
export class StrategiesController {
  constructor(private readonly strategiesService: StrategiesService) {}

  @Get()
  list(@Req() req: Request): Promise<StrategyLibraryRecord[]> {
    return this.strategiesService.list(req.user!.id);
  }

  @Put(':id')
  write(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<StrategyLibraryRecord> {
    return this.strategiesService.write(req.user!.id, id, body);
  }

  @Delete(':id')
  remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('expectedVersion') expectedVersion: unknown,
  ): Promise<StrategyLibraryRecord> {
    return this.strategiesService.remove(req.user!.id, id, expectedVersion);
  }
}
