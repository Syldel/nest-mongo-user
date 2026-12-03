import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type {
  PublishedStrategy,
  StrategyLibraryRecord,
} from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth/auth.guard';
import type { ActiveAccount } from '../auth/interfaces/active-account.interface';
import { RequirePermission } from '../auth/permissions/permission.guard';
import { MarketplaceService } from './marketplace.service';

/**
 * La marketplace (étape 5e). Lue et importée par tout compte connecté ;
 * publier et dépublier exigent un droit, relu en base à chaque requête
 * (`@RequirePermission`). Aucune route anonyme : le service qui garde les clés
 * d'agent n'en ouvre pas (décidé le 2026-12-02).
 *
 * Les corps sont reçus en `unknown` et contrôlés par le contrat partagé
 * (`checkMarketplacePublish`, `checkMarketplaceImport`), comme ceux de la
 * bibliothèque.
 */
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly marketplace: MarketplaceService) {}

  @Get()
  @UseGuards(AuthGuard)
  list(@Req() req: Request): Promise<PublishedStrategy[]> {
    return this.marketplace.list(req.user!.id);
  }

  /** `201` pour une nouvelle version, `200` pour une publication rejouée, rendue telle quelle. */
  @Post()
  @RequirePermission('strategy:publish')
  async publish(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublishedStrategy> {
    const { published, created } = await this.marketplace.publish(
      accountOf(req),
      body,
    );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return published;
  }

  /** `201` pour une copie rangée, `200` pour un import rejoué, rendu tel que le compte le range. */
  @Post(':publishedId/import')
  @UseGuards(AuthGuard)
  async importCopy(
    @Req() req: Request,
    @Param('publishedId') publishedId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StrategyLibraryRecord> {
    const { record, created } = await this.marketplace.importCopy(
      req.user!.id,
      publishedId,
      body,
    );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return record;
  }

  @Delete(':publishedId')
  @RequirePermission('strategy:unpublish')
  unpublish(
    @Req() req: Request,
    @Param('publishedId') publishedId: string,
  ): Promise<PublishedStrategy> {
    return this.marketplace.unpublish(accountOf(req), publishedId);
  }
}

/**
 * Le compte relu en base par `PermissionGuard`. Absent, la route a perdu son
 * garde : une erreur de programmation, qui échoue au lieu de publier sous le
 * nom du jeton.
 */
function accountOf(req: Request): ActiveAccount {
  if (!req.account) {
    throw new Error(
      'MarketplaceController: no account on the request, @RequirePermission is missing.',
    );
  }
  return req.account;
}
