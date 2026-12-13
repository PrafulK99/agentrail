import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';

import { ApplicationError } from '../../errors/index.js';

export async function hasSignupAdmission(
  executor: DatabaseExecutor,
  userId: string,
): Promise<boolean> {
  return databaseHooks(executor)?.hasSignupAdmission(executor, userId) ?? true;
}
/** Sign-up asks for an invite code, and this person has not entered one. */
export class InviteCodeRequiredError extends ApplicationError {
  readonly code = 'INVITE_CODE_REQUIRED';
  readonly statusCode = 403;
  constructor() {
    super(
      'Enter an invite code, or ask us for one, before you create an organization.',
    );
  }
}
