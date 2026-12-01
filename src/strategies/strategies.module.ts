import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserAuthModule } from '../auth/user-auth.module';
import {
  STRATEGIES_CONNECTION,
  Strategy,
  StrategySchema,
} from './strategy.schema';
import { StrategiesController } from './strategies.controller';
import { StrategiesService } from './strategies.service';

/**
 * La bibliothèque des stratégies (étape 5b), organisée comme un service à
 * venir (`hyperliquid-mobile/docs/strategies/strategy-model.md`, « Un module
 * organisé comme un service à venir ») :
 *
 * - **sa propre base**, par la connexion `STRATEGIES_CONNECTION` ouverte dans
 *   `AppModule` ; le _watcher_ des comptes ne la voit pas, ce qui est voulu :
 *   une stratégie de la bibliothèque n'est pas exécutée ;
 * - **rien n'est importé du reste que le garde d'authentification** : ni
 *   modèle `User`, ni service des comptes. La dépendance va dans l'autre sens
 *   (la suppression d'un compte appelle `removeAllOf`).
 */
@Module({
  imports: [
    MongooseModule.forFeature(
      [{ name: Strategy.name, schema: StrategySchema }],
      STRATEGIES_CONNECTION,
    ),
    UserAuthModule,
  ],
  controllers: [StrategiesController],
  providers: [StrategiesService],
  exports: [StrategiesService],
})
export class StrategiesModule {}
