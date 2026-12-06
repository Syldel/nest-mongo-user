import {
  Controller,
  INestApplication,
  Logger,
  Module,
  Post,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import type {
  AccountProfile,
  PermissionRequiredBody,
} from '@syldel/trading-shared-types';
import { AppModule } from '../src/app.module';
import { User } from '../src/users/user.schema';
import { UsersService } from '../src/users/users.service';
import { UserAuthModule } from '../src/auth/user-auth.module';
import { PermissionsModule } from '../src/auth/permissions/permissions.module';
import { RequirePermission } from '../src/auth/permissions/permission.guard';
import { generateServiceToken, generateUserToken } from './helpers/jwt.helper';

/**
 * Une route protégée par un droit, montée pour ce test seulement : la
 * première vraie (publier, étape 5e) n'existe pas encore. Le garde est celui
 * qu'elle portera, dans un module câblé comme le sien le sera.
 */
@Controller('permissions-e2e')
class ProtectedController {
  @Post('publish')
  @RequirePermission('strategy:publish')
  publish() {
    return { published: true };
  }
}

@Module({
  imports: [UserAuthModule, PermissionsModule],
  controllers: [ProtectedController],
})
class ProtectedModule {}

/**
 * Les droits du compte (étape 5d) de bout en bout, sur un vrai `mongod` (en
 * mémoire) : `select: false`, la projection qui le lève et l'`enum` d'une
 * mise à jour ne se prouvent pas sur un double.
 *
 * Les fichiers e2e partagent la base : ce fichier ne touche qu'à ses propres
 * comptes (`perm-e2e-…`).
 */
describe('Permissions (e2e)', () => {
  let app: INestApplication<App>;
  let userModel: Model<User>;
  let usersService: UsersService;

  let counter = 0;
  /** Un compte inséré tel quel : `roles` absent comme sur un compte d'avant 5d, ou rangé brut. */
  async function account(
    roles?: unknown,
  ): Promise<{ id: string; token: string }> {
    counter += 1;
    const now = new Date();
    const { insertedId } = await userModel.collection.insertOne({
      walletAddress: `0x${counter.toString(16).padStart(8, '0').padStart(40, 'b')}`,
      username: `perm-e2e-${counter}`,
      password: 'not-a-hash',
      tradingSettings: {},
      ...(roles === undefined ? {} : { roles }),
      createdAt: now,
      updatedAt: now,
    });
    const id = String(insertedId);
    return { id, token: generateUserToken(process.env.JWT_USER_SECRET!, id) };
  }

  const server = () => request(app.getHttpServer());
  const publish = (token: string) =>
    server()
      .post('/permissions-e2e/publish')
      .set('Authorization', `Bearer ${token}`);
  const me = async (token: string) =>
    (
      await server()
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as AccountProfile & Record<string, unknown>;

  beforeAll(async () => {
    process.env.JWT_USER_SECRET = 'a1'.repeat(32);
    process.env.JWT_SERVICE_SECRET = 'b2'.repeat(32);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule, ProtectedModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    userModel = app.get(getModelToken(User.name));
    usersService = app.get(UsersService);
  });

  afterAll(async () => {
    await userModel.deleteMany({ username: /^perm-e2e-/ });
    await app.close();
  });

  describe('/auth/me', () => {
    it('gives no permission to an account stored before roles existed', async () => {
      const { token } = await account();

      const profile = await me(token);

      expect(profile.permissions).toEqual([]);
      expect(profile).not.toHaveProperty('roles');
    });

    it('gives an admin its permissions, and never its roles', async () => {
      const { token } = await account(['admin']);

      const profile = await me(token);

      expect(profile.permissions).toEqual([
        'strategy:publish',
        'strategy:unpublish',
      ]);
      expect(profile).not.toHaveProperty('roles');
    });

    // Ni droit, ni silence : le rôle est nommé au journal, sinon on croirait
    // un droit retiré sans raison.
    it('gives nothing for a role it does not know, and logs it', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const { token } = await account(['superuser']);

      expect((await me(token)).permissions).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'unknown roles ignored, they give no permission: superuser',
        ),
      );
      warn.mockRestore();
    });
  });

  // Le bot n'exerce aucun droit : rien ne lui en est rendu.
  it('keeps roles and permissions away from the bot', async () => {
    await account(['admin']);

    const res = await server()
      .get('/internal/users')
      .set(
        'Authorization',
        `Bearer ${generateServiceToken(process.env.JWT_SERVICE_SECRET!)}`,
      )
      .expect(200);

    const mine = (res.body as Record<string, unknown>[]).filter((user) =>
      String(user.username).startsWith('perm-e2e-'),
    );
    expect(mine.length).toBeGreaterThan(0);
    for (const user of mine) {
      expect(user).not.toHaveProperty('roles');
      expect(user).not.toHaveProperty('permissions');
    }
  });

  it('keeps the roles out of what registering returns', async () => {
    const created = await usersService.create({
      walletAddress: `0x${'a'.repeat(40)}`,
      username: 'perm-e2e-registered',
      password: 'not-a-hash',
    });

    expect(created).not.toHaveProperty('roles');
  });

  describe('a route that requires a permission', () => {
    it('lets an account holding it through', async () => {
      const { token } = await account(['admin']);

      await publish(token).expect(201, { published: true });
    });

    it('refuses an account without it, naming the permission', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const { token } = await account();

      const res = await publish(token).expect(403);

      // Le refus se retrouve au journal : qui, quelle route, quel droit.
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /\[perm-e2e-\d+ [0-9a-f]{24}\] refused POST \/permissions-e2e\/publish: "strategy:publish" permission required/,
        ),
      );
      warn.mockRestore();

      const body: PermissionRequiredBody = {
        code: 'PERMISSION_REQUIRED',
        permission: 'strategy:publish',
        message:
          'This account does not have the "strategy:publish" permission.',
      };
      expect(res.body).toEqual(body);
    });

    it('refuses a request without a token before reading any permission', async () => {
      await server().post('/permissions-e2e/publish').expect(401);
    });

    // ⚠️ Le cœur de la décision : `JWT_USER_SECRET` est partagé avec le bot et
    // le gateway, qui savent signer un jeton utilisateur. Un rôle écrit dans
    // le jeton ne doit rien donner.
    it('ignores roles written into the token', async () => {
      const { id } = await account();
      const forged = new JwtService({
        secret: process.env.JWT_USER_SECRET,
      }).sign(
        {
          sub: id,
          wallet: '0x123',
          username: 'forged',
          roles: ['admin'],
          permissions: ['strategy:publish'],
        },
        { expiresIn: '60s' },
      );

      await publish(forged).expect(403);
    });

    // Relu en base à chaque requête : le même jeton, encore valide, perd le
    // droit dès que le rôle est retiré.
    it('stops granting as soon as the role is revoked, with the same token', async () => {
      const { id, token } = await account(['admin']);
      await publish(token).expect(201);

      await usersService.setRoles(id, []);

      await publish(token).expect(403);
      expect((await me(token)).permissions).toEqual([]);
    });

    it('refuses the token of an account that no longer exists', async () => {
      const { id, token } = await account(['admin']);
      await userModel.deleteOne({ _id: id });

      await publish(token).expect(401);
    });
  });

  describe('writing roles', () => {
    it('stores a known role, read back by the routes', async () => {
      const { id, token } = await account();

      await usersService.setRoles(id, ['admin']);

      expect(await usersService.findRoles(id)).toEqual(['admin']);
      await publish(token).expect(201);
    });

    // Sans `runValidators`, l'`enum` du schéma ne s'applique pas à une mise à
    // jour, et un rôle mal orthographié serait rangé sans un mot.
    it('refuses a role the schema does not know', async () => {
      const { id } = await account();

      await expect(
        usersService.setRoles(id, ['Admin' as never]),
      ).rejects.toThrow(/enum value|is not a valid/);
      expect(await usersService.findRoles(id)).toBeUndefined();
    });
  });
});
