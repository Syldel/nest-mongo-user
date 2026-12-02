import { ActiveUser } from '../auth/interfaces/active-user.interface';
import { ActiveService } from '../auth/interfaces/active-service.interface';
import { ActiveAccount } from '../auth/interfaces/active-account.interface';

declare module 'express' {
  interface Request {
    user?: ActiveUser;
    service?: ActiveService;
    /** Posé par `PermissionGuard` : le compte relu en base, ses droits compris. */
    account?: ActiveAccount;
  }
}
