import { ValidationError } from '../errors/index.js';
import { CANONICAL_UUID_PATTERN } from './uuid.js';

export const KEYSET_CURSOR_KINDS = [
  'admin_workflow_gate_verdicts',
  'current_user_organizations',
  'workspaces',
  'organization_memberships',
  'organization_people',
  'pending_invitations',
  'organization_invitations',
  'brand_vault_review',
  'brand_vault_versions',
  'topics',
  'recommendations',
  'pr_checks',
  'workflows',
  'tags',
  'simulation_runs',
  'simulation_reason_against',
  'simulation_competitor_reason',
  'simulation_analytics_run',
  'simulation_starter_repositories',
  'simulation_test_credentials',
  'connected_app_authorizations',
  'agent_readiness_scans',
  'admin_users',
  'admin_organizations',
  'admin_user_memberships',
  'admin_connected_apps',
  'admin_members',
  'admin_invitations',
  'admin_workspaces',
  'admin_runs',
  'admin_feedback_projects',
  'feedback_projects',
  'feedback_reports',
  'leaderboard',
  'admin_leaderboard_companies',
  'journey_sources',
  'attempt_namespaces',
  'workflow_attempts',
  'workflow_attempt_evidence',
  'plugins',
  'connector_inspections',
  'admin_journey_workspaces',
  'admin_linked_journeys',
  'admin_driver_segments',
  'admin_journey_revisions',
  'admin_invite_codes',
  'admin_invite_code_redemptions',
  'admin_invite_requests',
  'conversations',
  'scenario_versions',
  'admin_integrations',
  'journey_run_truth_joins',
  'journey_run_truth_window',
  'agent_tool_calls',
  'connector_tools',
  'journey_alert_stop_journeys',
  'admin_brand_attempts',
  'scenarios',
  'customer_executions',
] as const;

/** An extension can add its own namespaces while retaining existing cursor encodings. */
export interface ExtensionCursorKinds {
  core: (typeof KEYSET_CURSOR_KINDS)[number];
}
export type KeysetCursorKind = ExtensionCursorKinds[keyof ExtensionCursorKinds];

export interface TimestampIdCursor {
  readonly createdAt: Date;
  readonly id: string;
}

interface SerializedTimestampIdCursor {
  readonly v: 1;
  readonly kind: KeysetCursorKind;
  readonly createdAt: string;
  readonly id: string;
}

/** A page cursor the API did not issue, or no longer accepts. */
export function invalidCursor(): never {
  throw new ValidationError(
    'This page link is no longer valid. Start again from the first page.',
  );
}

export function encodeTimestampIdCursor(
  kind: KeysetCursorKind,
  cursor: TimestampIdCursor,
): string {
  const value: SerializedTimestampIdCursor = {
    v: 1,
    kind,
    createdAt: cursor.createdAt.toISOString(),
    id: cursor.id,
  };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeTimestampIdCursor(
  expectedKind: KeysetCursorKind,
  encoded: string | undefined,
): TimestampIdCursor | undefined {
  if (encoded === undefined) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<SerializedTimestampIdCursor>;
    if (
      value.v !== 1 ||
      value.kind !== expectedKind ||
      typeof value.createdAt !== 'string' ||
      typeof value.id !== 'string' ||
      !CANONICAL_UUID_PATTERN.test(value.id)
    ) {
      return invalidCursor();
    }
    const createdAt = new Date(value.createdAt);
    // A stored time is always written with a four-digit year. The six-digit
    // form JavaScript uses for other years can name a time before
    // PostgreSQL's earliest, so a cursor carrying one was not issued here.
    if (
      !Number.isFinite(createdAt.getTime()) ||
      createdAt.toISOString() !== value.createdAt ||
      !/^\d{4}-/.test(value.createdAt)
    ) {
      return invalidCursor();
    }
    return { createdAt, id: value.id };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalidCursor();
  }
}

/**
 * A cursor over a list ordered by a time and then a unique text key that is
 * not a UUID, such as a workspace's linked journeys, whose ids are the
 * linker's.
 */
export interface TimestampTextCursor {
  readonly at: Date;
  readonly key: string;
}

interface SerializedTimestampTextCursor {
  readonly v: 1;
  readonly kind: KeysetCursorKind;
  readonly at: string;
  readonly key: string;
}

export function encodeTimestampTextCursor(
  kind: KeysetCursorKind,
  cursor: TimestampTextCursor,
): string {
  const value: SerializedTimestampTextCursor = {
    v: 1,
    kind,
    at: cursor.at.toISOString(),
    key: cursor.key,
  };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeTimestampTextCursor(
  expectedKind: KeysetCursorKind,
  encoded: string | undefined,
): TimestampTextCursor | undefined {
  if (encoded === undefined) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<SerializedTimestampTextCursor>;
    if (
      value.v !== 1 ||
      value.kind !== expectedKind ||
      typeof value.at !== 'string' ||
      typeof value.key !== 'string' ||
      // PostgreSQL cannot hold the NUL character, so no key issued here has it.
      value.key.includes('\u0000')
    ) {
      return invalidCursor();
    }
    const at = new Date(value.at);
    // As a timestamp cursor's: only what a stored time can be.
    if (
      !Number.isFinite(at.getTime()) ||
      at.toISOString() !== value.at ||
      !/^\d{4}-/.test(value.at)
    ) {
      return invalidCursor();
    }
    return { at, key: value.key };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalidCursor();
  }
}

/**
 * A cursor over a list ordered by a unique text key and then id, such as tags
 * ordered by slug. Timestamp cursors cannot express that order.
 */
export interface TextIdCursor {
  readonly key: string;
  readonly id: string;
}

interface SerializedTextIdCursor {
  readonly v: 1;
  readonly kind: KeysetCursorKind;
  readonly key: string;
  readonly id: string;
}

export function encodeTextIdCursor(
  kind: KeysetCursorKind,
  cursor: TextIdCursor,
): string {
  const value: SerializedTextIdCursor = {
    v: 1,
    kind,
    key: cursor.key,
    id: cursor.id,
  };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeTextIdCursor(
  expectedKind: KeysetCursorKind,
  encoded: string | undefined,
): TextIdCursor | undefined {
  if (encoded === undefined) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<SerializedTextIdCursor>;
    if (
      value.v !== 1 ||
      value.kind !== expectedKind ||
      typeof value.key !== 'string' ||
      // PostgreSQL cannot hold the NUL character, so no key issued here has it.
      value.key.includes('\u0000') ||
      typeof value.id !== 'string' ||
      !CANONICAL_UUID_PATTERN.test(value.id)
    ) {
      return invalidCursor();
    }
    return { key: value.key, id: value.id };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalidCursor();
  }
}

/**
 * A cursor over a list shown in one of several orders, such as the
 * leaderboard's: a value of the ordering's column, then a text key and id
 * (company name, then id). `ordering` names the order it was issued in -- the
 * leaderboard's `score.desc` -- so a page link from one order is refused by
 * another instead of skipping or repeating rows. A `timestamp` value is
 * issued as UTC to the microsecond, `2026-10-11T17:33:05.843123Z`.
 */
export interface OrderedTextIdCursor {
  readonly ordering: string;
  readonly value: number | string;
  readonly key: string;
  readonly id: string;
}

interface SerializedOrderedTextIdCursor {
  readonly v: 1;
  readonly kind: KeysetCursorKind;
  readonly ordering: string;
  readonly value: number | string;
  readonly key: string;
  readonly id: string;
}

export function encodeOrderedTextIdCursor(
  kind: KeysetCursorKind,
  cursor: OrderedTextIdCursor,
): string {
  const value: SerializedOrderedTextIdCursor = {
    v: 1,
    kind,
    ordering: cursor.ordering,
    value: cursor.value,
    key: cursor.key,
    id: cursor.id,
  };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** The form a column's value takes in a cursor, checked before it reaches SQL. */
export type OrderedCursorValueKind = 'number' | 'text' | 'timestamp';

const ISSUED_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

function isValueOfKind(
  value: unknown,
  kind: OrderedCursorValueKind,
): value is number | string {
  switch (kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'text':
      // PostgreSQL cannot hold the NUL character, so no value issued here has it.
      return typeof value === 'string' && !value.includes('\u0000');
    case 'timestamp': {
      if (typeof value !== 'string' || !ISSUED_TIMESTAMP.test(value))
        return false;
      // A calendar date that does not exist, like February 30, does not
      // survive the round trip.
      const parsed = new Date(value);
      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 23) === value.slice(0, 23)
      );
    }
  }
}

export function decodeOrderedTextIdCursor(
  expectedKind: KeysetCursorKind,
  expected: {
    readonly ordering: string;
    readonly value: OrderedCursorValueKind;
  },
  encoded: string | undefined,
): OrderedTextIdCursor | undefined {
  if (encoded === undefined) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<SerializedOrderedTextIdCursor>;
    if (
      value.v !== 1 ||
      value.kind !== expectedKind ||
      value.ordering !== expected.ordering ||
      !isValueOfKind(value.value, expected.value) ||
      typeof value.key !== 'string' ||
      // PostgreSQL cannot hold the NUL character, so no key issued here has it.
      value.key.includes('\u0000') ||
      typeof value.id !== 'string' ||
      !CANONICAL_UUID_PATTERN.test(value.id)
    ) {
      return invalidCursor();
    }
    return {
      ordering: value.ordering,
      value: value.value,
      key: value.key,
      id: value.id,
    };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalidCursor();
  }
}

/**
 * A cursor over rows that have no id of their own, such as an aggregate per
 * group: a value of the ordering's column, then the text keys that make a
 * row unique, in order (a connector tool's method, then its name). As with
 * `OrderedTextIdCursor`, `ordering` names the order it was issued in.
 */
export interface OrderedKeysCursor {
  readonly ordering: string;
  readonly value: number | string;
  readonly keys: readonly string[];
}

interface SerializedOrderedKeysCursor {
  readonly v: 1;
  readonly kind: KeysetCursorKind;
  readonly ordering: string;
  readonly value: number | string;
  readonly keys: readonly string[];
}

export function encodeOrderedKeysCursor(
  kind: KeysetCursorKind,
  cursor: OrderedKeysCursor,
): string {
  const value: SerializedOrderedKeysCursor = {
    v: 1,
    kind,
    ordering: cursor.ordering,
    value: cursor.value,
    keys: cursor.keys,
  };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeOrderedKeysCursor(
  expectedKind: KeysetCursorKind,
  expected: {
    readonly ordering: string;
    readonly value: OrderedCursorValueKind;
    /** How many keys a row has. */
    readonly keys: number;
  },
  encoded: string | undefined,
): OrderedKeysCursor | undefined {
  if (encoded === undefined) return undefined;
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<SerializedOrderedKeysCursor>;
    if (
      value.v !== 1 ||
      value.kind !== expectedKind ||
      value.ordering !== expected.ordering ||
      !isValueOfKind(value.value, expected.value) ||
      !Array.isArray(value.keys) ||
      value.keys.length !== expected.keys ||
      // PostgreSQL cannot hold the NUL character, so no key issued here has it.
      !value.keys.every(
        (key: unknown) => typeof key === 'string' && !key.includes('\u0000'),
      )
    ) {
      return invalidCursor();
    }
    return {
      ordering: value.ordering,
      value: value.value,
      keys: value.keys,
    };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalidCursor();
  }
}
