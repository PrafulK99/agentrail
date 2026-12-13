/**
 * Refusals a client meets two ways: thrown by the code that checks first, or
 * translated from the database constraint that catches a race past the check.
 * Both read the same sentence, so they cannot drift apart.
 */
export const ALREADY_A_MEMBER_MESSAGE =
  'This person is already a member of the organization.';
export const OPEN_INVITATION_EXISTS_MESSAGE =
  'This person already has an open invitation. Resend it instead of sending a new one.';
export const REQUEST_REUSED_MESSAGE =
  'This request was already sent with different details. Send it again as a new request.';
export const CHANGE_IN_PROGRESS_MESSAGE =
  'Another change to this is still in progress. Wait for it to finish, then try again.';
export const INTEGRATION_ACCOUNT_TAKEN_MESSAGE =
  'This account is already connected to another Agentrail workspace. Connect a different account, or disconnect it there first.';
export const INTEGRATION_ALREADY_CONNECTED_MESSAGE =
  'This workspace already has a connection to this vendor. Disconnect it first, then connect again.';
