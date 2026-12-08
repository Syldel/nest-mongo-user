import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from './auth/auth.module';
import {
  requireDatabaseTarget,
  requireStrategiesDatabase,
} from './database/database-target';
import { ServiceAuthModule } from './auth/service-auth.module';
import { User, UserSchema } from './users/user.schema';
import { Pair, PairSchema } from './pairs/pair.schema';
import { StrategiesModule } from './strategies/strategies.module';
import { STRATEGIES_CONNECTION } from './strategies/strategy.schema';
import { HttpClientService } from './utils/http-client.service';
import { WebhookService } from './webhook/webhook.service';
import { MongoWatcherService } from './watcher/mongo-watcher.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      // La base est contrôlée et nommée avant toute connexion : un service qui
      // ouvrait la production depuis un poste de développement ne le disait
      // nulle part (voir `database-target.ts`).
      useFactory: (config: ConfigService) => {
        const uri = config.get<string>('MONGO_URI');
        const database = requireDatabaseTarget(uri, process.env.NODE_ENV);
        // En `warn` : la production n'affiche que `warn` et `error` (`main.ts`),
        // et c'est elle qui doit dire quelle base elle ouvre.
        new Logger('Database').warn(`Using MongoDB database "${database}"`);
        return { uri };
      },
    }),

    // La bibliothèque des stratégies, dans sa propre base (étape 5b) : les
    // mêmes identifiants que les comptes, un autre nom de base (`dbName`
    // l'emporte sur celui de l'URI). La base des comptes est contrôlée ici
    // aussi, pour refuser qu'elle serve aux deux.
    MongooseModule.forRootAsync({
      connectionName: STRATEGIES_CONNECTION,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const uri = config.get<string>('MONGO_URI');
        const accounts = requireDatabaseTarget(uri, process.env.NODE_ENV);
        const dbName = requireStrategiesDatabase(
          config.get<string>('STRATEGIES_DATABASE'),
          accounts,
          process.env.NODE_ENV,
        );
        new Logger('Database').warn(
          `Using MongoDB database "${dbName}" for the strategy library`,
        );
        return { uri, dbName };
      },
    }),

    // Le watcher surveille les comptes et les paires.
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Pair.name, schema: PairSchema },
    ]),

    AuthModule,
    ServiceAuthModule,
    StrategiesModule,
  ],
  providers: [HttpClientService, WebhookService, MongoWatcherService],
})
export class AppModule {}
