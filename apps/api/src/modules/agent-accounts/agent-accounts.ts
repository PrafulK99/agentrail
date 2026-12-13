import type { DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type { SimulationInbox } from '../../ports/simulation-inbox.js';
import { findOrganizationCreatorEmail, findOwnIds } from './repository.js';

/**
 * Our own agents' accounts on Agentrail. Brand discovery's getting in signs
 * up with `<inbox>+<workspace id>@<domain>` and a sign-up run used
 * `<inbox>+<execution id>@<domain>`; when the product is Agentrail itself,
 * that account is a new Agentrail organization. An email is ours only when
 * it is exactly the address our inbox gives one of our own ids: anyone can
 * hold an address on the same mail domain, and only we receive mail at our
 * inbox, so only we could have verified it (`identity/service.ts` refuses an
 * unverified email).
 */

type Inbox = Pick<SimulationInbox, 'addressOf'>;

const HEX_ID = /^[0-9a-f]{32}$/;

/**
 * The id the email's address was given for, when it has our inbox's shape;
 * null otherwise. The id is not yet checked to be one of ours.
 */
export function agentAccountIdOf(email: string, inbox: Inbox): string | null {
  const lower = email.toLowerCase();
  const plus = lower.indexOf('+');
  const at = lower.lastIndexOf('@');
  if (plus === -1 || at < plus) return null;
  const hex = lower.slice(plus + 1, at);
  if (!HEX_ID.test(hex)) return null;
  const id = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
  return inbox.addressOf(id).toLowerCase() === lower ? id : null;
}

/** The mail domain our inbox's addresses are on. */
export function agentMailDomainOf(inbox: Inbox): string {
  const sample = inbox.addressOf('00000000-0000-0000-0000-000000000000');
  return sample.slice(sample.lastIndexOf('@') + 1);
}

/** Each email that is one of our agents' accounts, with the id it names. */
export async function ownAgentAccounts<User extends { readonly email: string }>(
  executor: DatabaseExecutor,
  inbox: Inbox,
  users: readonly User[],
): Promise<User[]> {
  const named = users.flatMap((user) => {
    const id = agentAccountIdOf(user.email, inbox);
    return id === null ? [] : [{ user, id }];
  });
  const own = await findOwnIds(
    executor,
    named.map(({ id }) => id),
  );
  return named.filter(({ id }) => own.has(id)).map(({ user }) => user);
}

/**
 * Whether the organization was created by one of our agents' accounts.
 * Getting in never makes an account for such an organization's workspaces:
 * that account would be another Agentrail organization whose workspace's
 * getting in signs up again (2026-11-30: 56 accounts in an hour).
 */
export async function isOwnAgentOrganization(
  executor: DatabaseExecutor,
  inbox: Inbox,
  orgId: string,
): Promise<boolean> {
  const email = await findOrganizationCreatorEmail(executor, orgId);
  // Every organization has its creator (`organizations.created_by`).
  if (email === undefined)
    throw new InvariantViolationError(
      `organization ${orgId} has no creator to read`,
    );
  const own = await ownAgentAccounts(executor, inbox, [{ email }]);
  return own.length > 0;
}
