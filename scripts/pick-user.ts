import { isValidObjectId } from 'mongoose';
import { promptSelect, promptText } from '@syldel/micro-clack';
import { UsersService } from '../src/users/users.service';
import { User } from '../src/users/user.schema';

const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9_-]{3,20}$/;
const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

/**
 * Le compte qu'un script va modifier, désigné par son id, son wallet ou son
 * nom. Sorti de `set-agent-key` le 2026-12-01 pour `set-roles` : deux scripts
 * qui écrivent sur un compte doivent le désigner de la même façon.
 *
 * `null` si aucun compte ne correspond : c'est à l'appelant de le dire.
 */
export async function pickUser(
  usersService: UsersService,
): Promise<User | null> {
  const targetId = await promptSelect(
    'Choose id:',
    [
      { label: 'userId', value: 'userId' },
      { label: 'walletAddress', value: 'walletAddress' },
      { label: 'username', value: 'username' },
    ],
    4,
  );

  if (targetId === 'walletAddress') {
    const walletAddress = await promptText('Enter wallet address', {
      validate: (value) =>
        ETH_ADDRESS_REGEX.test(value) ||
        'Invalid wallet address. Must start with 0x and contain 40 hex characters.',
    });
    return usersService.findOneByWallet(walletAddress);
  }

  if (targetId === 'username') {
    const username = await promptText('Enter username', {
      validate: (value) =>
        USERNAME_REGEX.test(value) ||
        'Username must be 3-20 characters long and contain only letters, numbers, "_" or "-".',
    });
    return usersService.findOneByUsername(username);
  }

  const inputUserId = await promptText('Enter user id', {
    validate: (value) =>
      OBJECT_ID_REGEX.test(value) ||
      'Invalid user id. Must be a 24-character hexadecimal string.',
  });
  if (!isValidObjectId(inputUserId)) {
    throw new Error('Invalid user id. Must be a 24-character hex string.');
  }
  return usersService.findById(inputUserId);
}
