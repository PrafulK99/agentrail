import type { AccessReadResponse, AccessState } from '@agentrail/contracts';

import {
  INVITE_REASONS,
  agentOf,
  refusalOf,
  rowsFor,
  targetsOf,
  type GettingInRecord,
  type GettingInTarget,
} from './getting-in-task.js';
import type { GettingInRow } from './getting-in-repository.js';

/**
 * Where a workspace stands on getting in: not stored,
 * one pure function over rows that already exist. Read by the Access page
 * and the sign-up ask, and returned by `brand-vault-getting-in`.
 */

type Reason = NonNullable<AccessReadResponse['reason']>;

export interface TargetState {
  readonly target: GettingInTarget;
  readonly state: AccessState;
  /** Set when refused: the row that refused, and why. */
  readonly refused?: {
    readonly row: GettingInRow;
    readonly reason: Reason;
    readonly stoppedBy: string | null;
  };
}

/**
 * One target's state from its newest row: an
 * unended row or none is still trying; a failure of ours could not check,
 * since nothing tries that target again until an Admin asks or the next
 * discovery run (prod, 2026-11-22: "Still trying" for hours after the
 * attempt had ended "The sandbox stopped without reporting an end."); the first
 * `mail_not_arrived` of the workspace and any `rate_limited` stay still
 * trying (the next getting in reads the late mail, or tries after the
 * product's time); a `not_made` is refused only while a surface that takes
 * a credential has none.
 */
export function targetStateOf(
  target: GettingInTarget,
  record: GettingInRecord,
): TargetState {
  const [newest] = rowsFor(target, record.rows);
  if (newest === undefined || newest.endedAt === null)
    return { target, state: 'still_trying' };
  if (newest.failureCause !== null) return { target, state: 'could_not_check' };
  if (newest.result === 'done') return { target, state: 'signed_in' };
  const reason = refusalOf(newest);
  if (reason === null) return { target, state: 'still_trying' };
  if (reason === 'rate_limited') return { target, state: 'still_trying' };
  if (reason === 'mail_not_arrived') {
    const endedRows = record.rows.filter((row) => row.endedAt !== null);
    if (endedRows.length === 1) return { target, state: 'still_trying' };
  }
  if (reason === 'no_sign_up' && !record.surfaceWithoutCredential)
    return { target, state: 'not_needed' };
  return {
    target,
    state: 'refused',
    refused: {
      row: newest,
      reason,
      stoppedBy: agentOf(newest)?.stoppedBy ?? null,
    },
  };
}

/**
 * The overall state over every target: one refusal makes it refused, then a
 * target still being tried, then one we could not check.
 */
export function overallStateOf(states: readonly TargetState[]): AccessState {
  if (states.some((one) => one.state === 'refused')) return 'refused';
  if (states.length === 0 || states.some((one) => one.state === 'still_trying'))
    return 'still_trying';
  if (states.some((one) => one.state === 'could_not_check'))
    return 'could_not_check';
  if (states.some((one) => one.state === 'signed_in')) return 'signed_in';
  return 'not_needed';
}

/**
 * The targets the access read speaks for: those discovery would try, or the
 * website once it ended "no account to make" (no longer tried, and still
 * where the workspace stands).
 */
export function accessTargetsOf(record: GettingInRecord): GettingInTarget[] {
  const targets = targetsOf({
    reason: 'discovery',
    surfaceEntityId: undefined,
    website: record.website,
    surfaces: record.surfaces,
    credentials: record.credentials,
    rows: record.rows,
  });
  if (targets.length > 0 || record.website === null) return targets;
  return [{ kind: 'website', url: record.website }];
}

/**
 * The access read (§6.5): the state, why when refused, the refused surface
 * (null for the website, which has none yet), the ways in, and whether the
 * ask shows: refused, and refused again after the newest dismissal.
 */
export function accessStateOf(input: {
  readonly record: GettingInRecord;
  /** The workspace's address; null where no inbox is set. */
  readonly address: string | null;
  readonly dismissedAt: Date | null;
}): AccessReadResponse {
  const states = accessTargetsOf(input.record).map((target) =>
    targetStateOf(target, input.record),
  );
  const state = overallStateOf(states);
  const refused = states
    .flatMap((one) =>
      one.refused ? [{ ...one.refused, target: one.target }] : [],
    )
    .sort(
      (a, b) =>
        (b.row.endedAt?.getTime() ?? 0) - (a.row.endedAt?.getTime() ?? 0),
    )[0];
  if (state !== 'refused' || refused === undefined)
    return {
      state,
      reason: null,
      stoppedBy: null,
      surface: null,
      waysIn: [],
      inviteAddress: null,
      showAsk: false,
    };
  const invites = INVITE_REASONS.some((one) => one === refused.reason);
  const endedAt = refused.row.endedAt;
  return {
    state,
    reason: refused.reason,
    stoppedBy: refused.stoppedBy,
    surface:
      refused.target.kind === 'website'
        ? null
        : {
            id: refused.target.surface.id,
            kind: refused.target.kind,
            name:
              refused.target.surface.name ?? hostOf(refused.target.surface.key),
            host: hostOf(refused.target.surface.key),
          },
    waysIn: invites ? ['share_login', 'invite_address'] : ['share_login'],
    inviteAddress: invites ? input.address : null,
    showAsk:
      input.dismissedAt === null ||
      (endedAt !== null && endedAt > input.dismissedAt),
  };
}

/** A surface key's host: `mailer.example.com/login` → `mailer.example.com`. */
function hostOf(key: string): string {
  return key.split('/')[0] ?? key;
}
