import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserAuthModule } from '../auth/user-auth.module';
import { PermissionsModule } from '../auth/permissions/permissions.module';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceService } from './marketplace.service';
import {
  PublishedStrategyVersion,
  PublishedStrategyVersionSchema,
} from './published-strategy.schema';
import { Strategy, StrategySchema } from './strategy.schema';
import { WORKSPACE_CONNECTION } from '../database/workspace-connection';
import { StrategiesController } from './strategies.controller';
import { StrategiesService } from './strategies.service';

/**
 * La bibliothèque des stratégies (étape 5b), organisée comme un service à
 * venir (`hyperliquid-mobile/docs/strategies/strategy-model.md`, « Un module
 * organisé comme un service à venir ») :
 *
 * - **la base `workspace`**, par la connexion `WORKSPACE_CONNECTION` ouverte
 *   dans `AppModule`, que les charts partageront ; le _watcher_ des comptes ne
 *   la voit pas, ce qui est voulu : une stratégie de la bibliothèque n'est pas
 *   exécutée ;
 * - **rien n'est importé du reste que l'authentification** : le garde du
 *   jeton, et depuis la marketplace (étape 5e) les droits du compte, par
 *   `PermissionsModule` — l'interface « ce compte a-t-il ce droit ? » que la
 *   doc prévoyait, implémentée aujourd'hui par une lecture locale, demain par
 *   un appel au service des comptes. Aucun service des comptes n'est appelé
 *   d'ici ; la dépendance va dans l'autre sens (la suppression d'un compte
 *   appelle `removeAllOf`) ;
 * - **la marketplace** a sa collection, `published_strategies`, dans la même
 *   base (`published-strategy.schema.ts`).
 */
@Module({
  imports: [
    MongooseModule.forFeature(
      [
        { name: Strategy.name, schema: StrategySchema },
        {
          name: PublishedStrategyVersion.name,
          schema: PublishedStrategyVersionSchema,
        },
      ],
      WORKSPACE_CONNECTION,
    ),
    UserAuthModule,
    PermissionsModule,
  ],
  controllers: [StrategiesController, MarketplaceController],
  providers: [StrategiesService, MarketplaceService],
  exports: [StrategiesService, MarketplaceService],
})
export class StrategiesModule {}
