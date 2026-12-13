import { ApplicationError } from '../../errors/index.js';

/**
 * Setup is off, or the organization is outside the allowlist: every setup route answers this,
 * the availability route aside, so an organization outside the allowlist
 * sees what the switch off shows.
 */
export class SdkSetupUnavailableError extends ApplicationError {
  readonly code = 'SDK_SETUP_UNAVAILABLE';
  readonly statusCode = 404;

  constructor() {
    super(
      'Setting up the SDK from Agentrail is not available for this organization.',
    );
  }
}

/** GitHub refused to open a repository for a reason the Admin cannot fix from Agentrail. */
export class SdkSetupGithubRefusedError extends Error {
  override readonly name = 'SdkSetupGithubRefusedError';
}

/**
 * A Cloud start on an installation that may only read: Cloud needs Contents
 * write and Pull requests write. The page offers the Local Runner
 * on this code, and the link where an owner approves write access.
 */
export class SdkSetupWriteAccessMissingError extends ApplicationError {
  readonly code = 'SDK_SETUP_WRITE_ACCESS_MISSING';
  readonly statusCode = 409;

  constructor() {
    super(
      "Agentrail's GitHub app may only read these repositories, so it cannot open pull requests. Run them with the Local Runner, or ask an owner of the GitHub account to approve write access, then start again.",
    );
  }
}

/**
 * A start that would pass the organization's Cloud attempts for the UTC day: nothing starts, and the sentence says how
 * many are left.
 */
export class SdkSetupDailyLimitError extends ApplicationError {
  readonly code = 'SDK_SETUP_DAILY_LIMIT_REACHED';
  readonly statusCode = 409;

  constructor(input: {
    readonly asked: number;
    readonly left: number;
    readonly perDay: number;
  }) {
    const repositories =
      input.asked === 1
        ? '1 repository'
        : `${String(input.asked)} repositories`;
    super(
      `Starting ${repositories} would pass this organization's limit of ${String(input.perDay)} Cloud runs a day: ${String(input.left)} left until 00:00 UTC. Start fewer, or start the rest tomorrow.`,
    );
  }
}
