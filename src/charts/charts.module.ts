import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserAuthModule } from '../auth/user-auth.module';
import { WORKSPACE_CONNECTION } from '../database/workspace-connection';
import { ChartLayout, ChartLayoutSchema } from './chart-layout.schema';
import { ChartsController } from './charts.controller';
import { ChartsService } from './charts.service';

/**
 * Les charts de la watchlist (étape 4b), dans la base `workspace` à côté de la
 * bibliothèque, organisés comme elle en service à venir : rien n'est importé
 * du reste que le garde du jeton. Le _watcher_ des comptes ne voit pas cette
 * base, ce qui est voulu : le bot ne lit jamais un chart. La suppression d'un
 * compte appelle `removeAllOf`, la dépendance allant des comptes vers ce
 * module et jamais l'inverse.
 */
@Module({
  imports: [
    MongooseModule.forFeature(
      [{ name: ChartLayout.name, schema: ChartLayoutSchema }],
      WORKSPACE_CONNECTION,
    ),
    UserAuthModule,
  ],
  controllers: [ChartsController],
  providers: [ChartsService],
  exports: [ChartsService],
})
export class ChartsModule {}
