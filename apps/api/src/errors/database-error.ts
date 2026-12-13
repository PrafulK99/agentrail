import { DatabaseUnavailableError, isPostgresDriverError } from '@agentrail/db';

import { ApplicationError } from './application-error.js';
import {
  ALREADY_A_MEMBER_MESSAGE,
  OPEN_INVITATION_EXISTS_MESSAGE,
  REQUEST_REUSED_MESSAGE,
  CHANGE_IN_PROGRESS_MESSAGE,
  INTEGRATION_ACCOUNT_TAKEN_MESSAGE,
  INTEGRATION_ALREADY_CONNECTED_MESSAGE,
} from './conflict-messages.js';

interface PostgreSqlErrorShape {
  readonly code?: unknown;
  readonly table?: unknown;
  readonly column?: unknown;
  readonly dataType?: unknown;
  readonly constraint?: unknown;
  readonly routine?: unknown;
  readonly stack?: unknown;
}

const FEEDBACK_SLUG_TAKEN_MESSAGE =
  'A feedback project has used this address, now or before. Choose a different slug.';

// The duplicates a client can cause, each with the code clients branch on and
// the sentence the person reads.
const CONSTRAINT_CONFLICTS: Readonly<
  Record<string, { readonly code: string; readonly message: string }>
> = {
  users_email_unique: {
    code: 'IDENTITY_RECONCILIATION_REQUIRED',
    message:
      'Another account already uses this email address. Contact support to sort it out.',
  },
  organizations_created_by_unique: {
    code: 'SELF_CREATED_ORGANIZATION_LIMIT',
    message: 'You have already created an organization.',
  },
  organization_memberships_org_user_unique: {
    code: 'ACTIVE_MEMBERSHIP_EXISTS',
    message: ALREADY_A_MEMBER_MESSAGE,
  },
  organization_invitations_live_org_email_unique: {
    code: 'LIVE_INVITATION_EXISTS',
    message: OPEN_INVITATION_EXISTS_MESSAGE,
  },
  workspaces_live_org_domain_unique: {
    code: 'DOMAIN_ALREADY_IN_USE',
    message:
      'Another workspace in this organization already uses this website.',
  },
  // Two workspaces connecting one vendor account at once, or two Admins
  // connecting one workspace to a vendor at once: the second reads what the
  // service's own check says.
  integration_connections_live_account_unique: {
    code: 'INTEGRATION_ACCOUNT_TAKEN',
    message: INTEGRATION_ACCOUNT_TAKEN_MESSAGE,
  },
  integration_connections_live_workspace_provider_unique: {
    code: 'INTEGRATION_ALREADY_CONNECTED',
    message: INTEGRATION_ALREADY_CONNECTED_MESSAGE,
  },
  tags_live_slug_unique: {
    code: 'TAG_NAME_TAKEN',
    message: 'A tag with this name already exists. Choose a different name.',
  },
  // A slug any project has held, deleted or renamed from, is taken for good.
  feedback_projects_slug_unique: {
    code: 'FEEDBACK_SLUG_TAKEN',
    message: FEEDBACK_SLUG_TAKEN_MESSAGE,
  },
  feedback_slugs_pkey: {
    code: 'FEEDBACK_SLUG_TAKEN',
    message: FEEDBACK_SLUG_TAKEN_MESSAGE,
  },
  auth_sync_operations_user_idempotency_unique: {
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: REQUEST_REUSED_MESSAGE,
  },
  auth_sync_operations_support_idempotency_unique: {
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: REQUEST_REUSED_MESSAGE,
  },
  auth_sync_operations_system_idempotency_unique: {
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: REQUEST_REUSED_MESSAGE,
  },
  auth_sync_operations_nonterminal_resource_unique: {
    code: 'RESOURCE_OPERATION_IN_PROGRESS',
    message: CHANGE_IN_PROGRESS_MESSAGE,
  },
  // Ask Agentrail: a card is approved or rejected once.
  conversation_events_decision_card_unique: {
    code: 'CARD_ALREADY_DECIDED',
    message: 'This card was already decided.',
  },
};
function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// PostgreSQL's own word that it cannot serve at all: a broken connection
// (class 08), exhausted resources (class 53), or a server shutting down,
// crashing or still starting (57P01-57P03).
function isUnavailable(sqlState: string): boolean {
  return (
    sqlState.startsWith('08') ||
    sqlState.startsWith('53') ||
    sqlState === '57P01' ||
    sqlState === '57P02' ||
    sqlState === '57P03'
  );
}

export function isPostgreSqlError(
  error: unknown,
): error is PostgreSqlErrorShape {
  return isPostgresDriverError(error);
}

export class NamedConstraintConflictError extends ApplicationError {
  readonly statusCode = 409;

  constructor(
    readonly code: string,
    message: string,
    options: { cause: unknown },
  ) {
    super(message, options);
  }
}

/**
 * PostgreSQL rejected a query the code sent: a value or a statement the
 * database refuses. Requests are checked before they reach a query, so this
 * is our mistake and carries no status. It keeps the SQLSTATE and the table,
 * column, data type, constraint and routine names, never PostgreSQL's message
 * or detail, which can repeat the values that were sent.
 *
 * Its stack is the query's: the frames the driver and Kysely recorded, down to
 * the repository call that ran it, without the driver's first line, which is
 * PostgreSQL's message.
 */
export class DatabaseQueryError extends Error {
  override readonly name = 'DatabaseQueryError';
  readonly sqlState: string | undefined;
  readonly table: string | undefined;
  readonly column: string | undefined;
  readonly dataType: string | undefined;
  readonly constraint: string | undefined;
  readonly routine: string | undefined;

  constructor(error: PostgreSqlErrorShape) {
    const sqlState = stringField(error.code);
    super(`PostgreSQL rejected a query${sqlState ? ` (${sqlState})` : ''}`);
    this.sqlState = sqlState;
    this.table = stringField(error.table);
    this.column = stringField(error.column);
    this.dataType = stringField(error.dataType);
    this.constraint = stringField(error.constraint);
    this.routine = stringField(error.routine);
    const frames = stringField(error.stack)
      ?.split('\n')
      .filter((line) => /^\s+at /.test(line));
    if (frames?.length) {
      this.stack = [`${this.name}: ${this.message}`, ...frames].join('\n');
    }
  }
}

/**
 * Turns a PostgreSQL error into one Argus owns, before anything logs or
 * reports it. A named duplicate is a conflict the client is answered with;
 * the rest are failures of ours, named by what they are.
 */
export function translateDatabaseError(error: unknown): unknown {
  if (!isPostgreSqlError(error)) return error;
  const sqlState = stringField(error.code);
  const constraint = stringField(error.constraint);
  const conflict = constraint ? CONSTRAINT_CONFLICTS[constraint] : undefined;
  if (conflict) {
    return new NamedConstraintConflictError(conflict.code, conflict.message, {
      cause: new DatabaseQueryError(error),
    });
  }
  if (sqlState === '55P03') {
    return new NamedConstraintConflictError(
      'RESOURCE_OPERATION_IN_PROGRESS',
      CHANGE_IN_PROGRESS_MESSAGE,
      { cause: new DatabaseQueryError(error) },
    );
  }
  if (sqlState && isUnavailable(sqlState)) {
    return new DatabaseUnavailableError(
      `PostgreSQL is unavailable (${sqlState})`,
    );
  }
  return new DatabaseQueryError(error);
}

export async function withDatabaseErrorTranslation<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw translateDatabaseError(error);
  }
}
