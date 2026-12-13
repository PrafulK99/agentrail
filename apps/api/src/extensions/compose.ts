import type { DatabaseRuntime } from '@agentrail/db';

import { ConfigurationError } from '../errors/index.js';
import type { ApiExtension, WebhookRepositoryScope } from './api-extension.js';

/** The slots Core does not read yet; an extension that fills one is refused. */
const UNREAD_SLOTS = [
  'configSchema',
  'migrations',
  'roles',
  'identityMirror',
  'captureRouting',
  'settledJourneyReader',
] as const;

const KNOWN_SLOTS = new Set<string>([
  'id',
  'databaseHooks',
  'openapi',
  'registerRoutes',
  'jobs',
  'tools',
  'webhooks',
  'quota',
  'linkingEngine',
  'captureObserver',
  'onWorkspaceDeleted',
  ...UNREAD_SLOTS,
]);

/**
 * Refuses an extension list Core cannot run as given: an unknown slot, a slot
 * Core does not read yet, or one slot that takes a single value filled twice.
 */
export function checkExtensions(extensions: readonly ApiExtension[]): void {
  const ids = new Set<string>();
  for (const extension of extensions) {
    if (ids.has(extension.id))
      throw new ConfigurationError(
        `The API extension ${extension.id} is given twice`,
      );
    ids.add(extension.id);
    for (const key of Object.keys(extension)) {
      if (!KNOWN_SLOTS.has(key))
        throw new ConfigurationError(
          `The API extension ${extension.id} sets unknown slot ${key}`,
        );
    }
    for (const slot of UNREAD_SLOTS) {
      if (extension[slot] !== undefined)
        throw new ConfigurationError(
          `The API extension ${extension.id} sets ${slot}, which Core does not read yet`,
        );
    }
  }
}

type SingleSlot = 'databaseHooks' | 'quota' | 'linkingEngine';

/** The one extension's value for a slot only one may fill, if any fills it. */
export function singleSlot<Slot extends SingleSlot>(
  extensions: readonly ApiExtension[],
  slot: Slot,
): ApiExtension[Slot] | undefined {
  const filled = extensions.filter(
    (extension) => extension[slot] !== undefined,
  );
  if (filled.length > 1)
    throw new ConfigurationError(
      `The API extensions ${filled.map((extension) => extension.id).join(', ')} each set ${slot}; only one may`,
    );
  return filled[0]?.[slot];
}

/**
 * Whether any extension claims a repository's pushes: undefined when none
 * claims any, so Core hands no push to the hosting events.
 */
export function repositoryClaimsOf(
  extensions: readonly ApiExtension[],
  database: DatabaseRuntime['db'],
): ((scope: WebhookRepositoryScope) => Promise<boolean>) | undefined {
  const claims: Array<
    (
      scope: WebhookRepositoryScope,
      database: DatabaseRuntime['db'],
    ) => Promise<boolean>
  > = [];
  for (const extension of extensions) {
    extension.webhooks?.({
      claimRepositoryPushes: (claim) => {
        claims.push(claim);
      },
    });
  }
  if (claims.length === 0) return undefined;
  return async (scope) =>
    (await Promise.all(claims.map((claim) => claim(scope, database)))).some(
      Boolean,
    );
}
