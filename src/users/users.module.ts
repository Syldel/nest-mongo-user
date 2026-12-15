import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from './user.schema';
import { UsersService } from './users.service';
import { ServiceAuthModule } from '../auth/service-auth.module';
import { InternalUsersController } from './internal-users.controller';
import { PairsModule } from '../pairs/pairs.module';
import { StrategiesModule } from '../strategies/strategies.module';
import { ChartsModule } from '../charts/charts.module';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    ServiceAuthModule,
    PairsModule,
    StrategiesModule,
    ChartsModule,
  ],
  controllers: [InternalUsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
