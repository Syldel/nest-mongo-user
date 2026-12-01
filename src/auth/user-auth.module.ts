import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { StringValue } from 'ms';
import { JWT_ALGORITHM, requireJwtSecret } from './jwt-secret';
import { AuthGuard } from './auth.guard';

/**
 * Le jeton utilisateur et son garde, à part d'`AuthModule`, comme
 * `ServiceAuthModule` l'est pour les jetons de service.
 *
 * Sorti le 2026-12-01 pour les paires (`PairsModule`) : leurs routes sont
 * gardées par `AuthGuard`, et `/auth/me` assemble les paires. Laissé dans
 * `AuthModule`, le jeton aurait fait importer `AuthModule` par `PairsModule`
 * et `PairsModule` par `AuthModule`.
 */
@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => {
        const secret = requireJwtSecret(
          'JWT_USER_SECRET',
          config.get<string>('JWT_USER_SECRET'),
        );
        const expiresIn = config.get<string>('JWT_EXPIRES_IN') || '3600s';

        return {
          secret: secret,
          signOptions: {
            algorithm: JWT_ALGORITHM,
            expiresIn: expiresIn as StringValue,
          },
          verifyOptions: { algorithms: [JWT_ALGORITHM] },
        };
      },
    }),
  ],
  providers: [AuthGuard],
  exports: [JwtModule, AuthGuard],
})
export class UserAuthModule {}
