import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ServiceAuthModule } from '../auth/service-auth.module';
import { UserAuthModule } from '../auth/user-auth.module';
import { User, UserSchema } from '../users/user.schema';
import { ExchangesController } from './exchanges.controller';
import { Pair, PairSchema } from './pair.schema';
import { PairVersion, PairVersionSchema } from './pair-version.schema';
import {
  ExchangeSwitchEntry,
  ExchangeSwitchEntrySchema,
} from './exchange-switch.schema';
import {
  BotDecisionEntry,
  BotDecisionEntrySchema,
} from './bot-decision.schema';
import { PairHistoryController } from './pair-history.controller';
import { PairHistoryService } from './pair-history.service';
import { BotDecisionsController } from './bot-decisions.controller';
import { BotDecisionsService } from './bot-decisions.service';
import { PairsMigrationService } from './pairs-migration.service';
import { PairsController } from './pairs.controller';
import { PairsService } from './pairs.service';

/**
 * Les paires du compte (étape 5a). Elles restent avec le compte, dans sa
 * base, à la différence du futur module `strategies` : elles vivent avec
 * l'agent qui signe et le bot qui les lit.
 *
 * Les décisions réelles du bot (étape 4a, `BotDecisionEntry`) y sont rangées
 * avec l'historique des paires, dont elles nomment la version.
 * L'historique d'une paire (étape 5a, `PairHistoryService`) relit les trois
 * ensemble — versions, interrupteur, décisions — pour la revue du bot.
 *
 * Le modèle `User` est enregistré ici aussi, plutôt qu'importé d'`UsersModule` :
 * `UsersModule` importe ce module pour assembler `/internal/users`, et
 * `@nestjs/mongoose` réutilise le modèle déjà compilé sur la connexion.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Pair.name, schema: PairSchema },
      { name: PairVersion.name, schema: PairVersionSchema },
      { name: ExchangeSwitchEntry.name, schema: ExchangeSwitchEntrySchema },
      { name: BotDecisionEntry.name, schema: BotDecisionEntrySchema },
      { name: User.name, schema: UserSchema },
    ]),
    UserAuthModule,
    ServiceAuthModule,
  ],
  controllers: [
    PairsController,
    ExchangesController,
    BotDecisionsController,
    PairHistoryController,
  ],
  providers: [
    PairsService,
    PairsMigrationService,
    BotDecisionsService,
    PairHistoryService,
  ],
  exports: [PairsService, PairsMigrationService, MongooseModule],
})
export class PairsModule {}
