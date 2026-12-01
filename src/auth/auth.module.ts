import { Module } from '@nestjs/common';

import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { UserAuthModule } from './user-auth.module';
import { UsersModule } from '../users/users.module';
import { PairsModule } from '../pairs/pairs.module';
import { MongooseModule } from '@nestjs/mongoose';
import {
  LoginThrottle,
  LoginThrottleSchema,
} from './login-throttle/login-throttle.schema';
import { LoginThrottleService } from './login-throttle/login-throttle.service';
import { PermissionsModule } from './permissions/permissions.module';

@Module({
  imports: [
    UserAuthModule,
    UsersModule,
    PairsModule,
    PermissionsModule,
    MongooseModule.forFeature([
      { name: LoginThrottle.name, schema: LoginThrottleSchema },
    ]),
  ],
  providers: [AuthService, LoginThrottleService],
  exports: [UserAuthModule, LoginThrottleService],
  controllers: [AuthController],
})
export class AuthModule {}
