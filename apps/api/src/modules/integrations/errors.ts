import type { IntegrationProvider } from '@agentrail/db';

import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../errors/index.js';
import {
  INTEGRATION_ACCOUNT_TAKEN_MESSAGE,
  INTEGRATION_ALREADY_CONNECTED_MESSAGE,
} from '../../errors/conflict-messages.js';

/**
 * The answers the Integrations page reads. Each says what happened and what to do, in the page's words, and never
 * names another workspace or organization.
 */

const VENDOR_NAMES: Record<IntegrationProvider, string> = {
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
};

export function vendorDisplayName(provider: IntegrationProvider): string {
  return VENDOR_NAMES[provider];
}

/**
 * The state is not this Admin's, has expired, or the vendor refused the code.
 * One answer for all of them: telling them apart helps only a forger.
 */
export class IntegrationLinkInvalidError extends ValidationError {
  constructor() {
    super(
      "This connect link has expired or wasn't started by you. Start again from Integrations.",
    );
  }
}

/** The vendor account is live in another workspace (unnamed on purpose). */
export class IntegrationAccountTakenError extends ConflictError {
  constructor() {
    super(INTEGRATION_ACCOUNT_TAKEN_MESSAGE);
  }
}

/**
 * The workspace already has a live connection to this vendor: one per vendor.
 * The same sentence the unique index's conflict reads.
 */
export class IntegrationAlreadyConnectedError extends ConflictError {
  constructor() {
    super(INTEGRATION_ALREADY_CONNECTED_MESSAGE);
  }
}

/** GitHub does not list the installation for the person who came back with it. */
export class GithubInstallationNotAccessibleError extends AuthorizationError {
  constructor() {
    super("This GitHub installation isn't one you can access.");
  }
}

/** The vendor is not set up in this environment. */
export class IntegrationUnavailableError extends NotFoundError {
  constructor(provider: IntegrationProvider) {
    super(`${VENDOR_NAMES[provider]} is not available in this environment.`);
  }
}

/** A webhook whose signature or timestamp does not verify: nothing is published. */
export class IntegrationWebhookInvalidError extends ValidationError {
  constructor() {
    super(
      'The webhook signature is not valid. Send the event again with a valid signature.',
    );
  }
}
