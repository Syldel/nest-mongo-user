import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { PairRecord } from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth/auth.guard';
import { PairsService } from './pairs.service';

/**
 * Les paires du compte (étape 5a). Le propriétaire est toujours celui du
 * jeton : aucune route ne prend un compte en paramètre.
 *
 * Les corps sont reçus en `unknown` et contrôlés par le contrat partagé
 * (`checkPairCreate`, `checkPairWrite`), pas par un DTO : l'app applique le
 * même contrôle avant d'envoyer, et un DTO serait une seconde définition de
 * la paire, libre de diverger.
 */
@Controller('pairs')
@UseGuards(AuthGuard)
export class PairsController {
  constructor(private readonly pairsService: PairsService) {}

  @Get()
  list(@Req() req: Request): Promise<PairRecord[]> {
    return this.pairsService.list(req.user!.id);
  }

  @Post()
  create(@Req() req: Request, @Body() body: unknown): Promise<PairRecord> {
    return this.pairsService.create(req.user!.id, body);
  }

  @Put(':id')
  replace(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<PairRecord> {
    return this.pairsService.replace(req.user!.id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('expectedVersion') expectedVersion: unknown,
  ): Promise<void> {
    return this.pairsService.remove(req.user!.id, id, expectedVersion);
  }
}
