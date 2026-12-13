import type { ConnectedAppAccount } from '../../ports/connected-app-auth-server.js';

export { MCP_SCOPE } from '../../ports/connected-app-auth-server.js';

export const ACCESS_TOKEN_SECONDS = 60 * 60;

/**
 * The library's account is one person in one organization, written as the
 * directory's user ID and organization ID with a colon between them:
 * `user_…:org_…` for a WorkOS directory, `luser_…:lorg_…` for Core's own.
 * Neither ID ever contains a colon, so the account splits in one place; any
 * other character an ID holds is a letter, a digit, `_` or `-`. Every WorkOS
 * account an existing sign-in record holds still matches.
 */
const DIRECTORY_ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,127}';
const ACCOUNT_PATTERN = new RegExp(
  `^(${DIRECTORY_ID}):(${DIRECTORY_ID})$`,
  'u',
);

export class MalformedAccountError extends Error {
  override readonly name = 'MalformedAccountError';
  constructor() {
    super(
      'A sign-in record names an account that is not a directory user and organization',
    );
  }
}

export function accountIdOf(account: ConnectedAppAccount): string {
  return `${account.externalAuthUserId}:${account.externalAuthOrgId}`;
}

export function accountOf(accountId: string): ConnectedAppAccount {
  const match = ACCOUNT_PATTERN.exec(accountId);
  const [, externalAuthUserId, externalAuthOrgId] = match ?? [];
  if (externalAuthUserId === undefined || externalAuthOrgId === undefined) {
    throw new MalformedAccountError();
  }
  return { externalAuthUserId, externalAuthOrgId };
}
