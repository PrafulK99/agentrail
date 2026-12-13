/**
 * How every branch SDK setup pushes begins: `agentrail/sdk-setup-<plan>`,
 * with `-2`, `-3` for a new branch.
 * PR checks reads it too, to leave Agentrail's own setup pull requests
 * alone (§10).
 */
export const SDK_SETUP_BRANCH_PREFIX = 'agentrail/sdk-setup-';
