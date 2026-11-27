import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from './auth/auth.module';
import { requireDatabaseTarget } from './database/database-target';
import { ServiceAuthModule } from './auth/service-auth.module';
import { User, UserSchema } from './users/user.schema';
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
        new Logger('Database').log(`Using MongoDB database "${database}"`);
        return { uri };
      },
    }),

    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),

    AuthModule,
    ServiceAuthModule,
  ],
  providers: [HttpClientService, WebhookService, MongoWatcherService],
})
export class AppModule {}
