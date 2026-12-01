import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type {
  AccountPermission,
  PermissionRequiredBody,
} from '@syldel/trading-shared-types';
import { AuthGuard } from '../auth.guard';
import { PermissionGuard, RequirePermission } from './permission.guard';
import { PermissionsService } from './permissions.service';

class Routes {
  @RequirePermission('strategy:publish')
  publish() {}

  // Un garde posé sans droit : une erreur de programmation.
  unguarded() {}
}

function handlerOf(method: keyof Routes): (...args: unknown[]) => unknown {
  return Object.getOwnPropertyDescriptor(Routes.prototype, method)?.value as (
    ...args: unknown[]
  ) => unknown;
}

function httpContext(
  method: keyof Routes,
  request: Partial<Request>,
): ExecutionContext {
  return {
    getHandler: () => handlerOf(method),
    getClass: () => Routes,
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', path: '/test', ...request }),
    }),
  } as unknown as ExecutionContext;
}

const USER = { id: '0123456789abcdef01234567', wallet: '0x1', username: 'u1' };

describe('PermissionGuard', () => {
  type Access = { username: string; permissions: AccountPermission[] };
  let accessOf: jest.Mock<Promise<Access | null>, [string]>;
  let guard: PermissionGuard;

  beforeEach(() => {
    accessOf = jest.fn<Promise<Access | null>, [string]>();
    guard = new PermissionGuard(new Reflector(), {
      accessOf,
    } as unknown as PermissionsService);
  });

  // L'ordre compte : le droit se lit pour l'utilisateur que le jeton désigne.
  it('puts the user token guard before the permission guard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf('publish'))).toEqual([
      AuthGuard,
      PermissionGuard,
    ]);
  });

  it('lets through an account holding the permission', async () => {
    accessOf.mockResolvedValue({
      username: 'u1',
      permissions: ['strategy:publish'],
    });

    await expect(
      guard.canActivate(httpContext('publish', { user: USER })),
    ).resolves.toBe(true);
    expect(accessOf).toHaveBeenCalledWith(USER.id);
  });

  it('refuses an account without it, with a body naming the permission', async () => {
    accessOf.mockResolvedValue({
      username: 'u1',
      permissions: ['strategy:unpublish'],
    });

    const thrown = await guard
      .canActivate(httpContext('publish', { user: USER }))
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(ForbiddenException);
    const body: PermissionRequiredBody = {
      code: 'PERMISSION_REQUIRED',
      permission: 'strategy:publish',
      message: 'This account does not have the "strategy:publish" permission.',
    };
    expect((thrown as ForbiddenException).getResponse()).toEqual(body);
  });

  it('refuses an account with no permission at all', async () => {
    accessOf.mockResolvedValue({ username: 'u1', permissions: [] });

    await expect(
      guard.canActivate(httpContext('publish', { user: USER })),
    ).rejects.toThrow(ForbiddenException);
  });

  // Un jeton encore valide d'un compte supprimé.
  it('refuses a token whose account no longer exists', async () => {
    accessOf.mockResolvedValue(null);

    await expect(
      guard.canActivate(httpContext('publish', { user: USER })),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('refuses a request that no user token guard authenticated', async () => {
    await expect(guard.canActivate(httpContext('publish', {}))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(accessOf).not.toHaveBeenCalled();
  });

  it('fails loudly on a route that declares no permission', async () => {
    await expect(
      guard.canActivate(httpContext('unguarded', { user: USER })),
    ).rejects.toThrow('Routes.unguarded without a required permission');
    expect(accessOf).not.toHaveBeenCalled();
  });
});
