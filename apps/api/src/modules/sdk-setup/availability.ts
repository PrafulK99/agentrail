import { canonicalUuidSchema } from '@agentrail/contracts';

import { ConfigurationError } from '../../errors/index.js';

/**
 * SDK setup's switch and its organization allowlist: `SDK_SETUP_ENABLED`, a key of
 * the API secret, and `SDK_SETUP_ORG_IDS`, a plain stack setting.
 */
export interface SdkSetupSwitch {
  readonly enabled: boolean;
  /**
   * The local organization ids setup is on for, while the switch is on;
   * null when the setting is unset, which means every organization.
   */
  readonly organizationIds: ReadonlySet<string> | null;
}

/**
 * Whether setup is available to an organization: the switch and the
 * allowlist, nothing else. Every setup entry point asks it (the routes, the
 * agent tools, discovery, a start, the claim, the wake's count) and so does
 * the availability route the web reads. An organization outside the
 * allowlist sees exactly what the switch off shows.
 */
export function sdkSetupAvailable(
  setting: SdkSetupSwitch | undefined,
  orgId: string,
): boolean {
  if (setting === undefined || !setting.enabled) return false;
  return setting.organizationIds === null || setting.organizationIds.has(orgId);
}

const SETTING = 'SDK_SETUP_ORG_IDS';

/**
 * `SDK_SETUP_ORG_IDS` as set: comma-separated lowercase organization ids.
 * A value whose meaning is unclear stops the API: an empty list could mean
 * no one or everyone, so an empty value, an empty entry (`a,,b`, a trailing
 * comma) and an id that does not parse are each refused, naming the key.
 */
export function parseSdkSetupOrganizationIds(text: string): Set<string> {
  const entries = text.split(',').map((entry) => entry.trim());
  if (entries.every((entry) => entry === ''))
    throw new ConfigurationError(
      `${SETTING} is set but lists no organization: leave it unset for every organization`,
    );
  if (entries.includes(''))
    throw new ConfigurationError(
      `${SETTING} has an empty entry: separate organization ids with single commas`,
    );
  const ids = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (!canonicalUuidSchema.safeParse(entry).success)
      throw new ConfigurationError(
        `${SETTING} entry ${String(index + 1)} is not a lowercase organization id`,
      );
    ids.add(entry);
  }
  return ids;
}
