import type { DatabaseExecutor } from '@agentrail/db';

import type {
  ApiKeyAttribution,
  RequestAttribution,
} from '../access/access-context-service.js';
import {
  insertAuditEvent,
  insertAuditEvents,
  type AuditEventInsert,
} from './audit-event-repository.js';

export type AuditAttribution =
  | RequestAttribution
  | ApiKeyAttribution
  | {
      readonly caller: { readonly type: 'support'; readonly ref: string };
      readonly authorityUserId: null;
      readonly authenticationMode: 'system';
    }
  | {
      readonly caller: { readonly type: 'system'; readonly ref: string };
      readonly authorityUserId: null;
      readonly authenticationMode: 'system';
    }
  | {
      readonly caller: { readonly type: 'external_auth'; readonly ref: string };
      readonly authorityUserId: null;
      readonly authenticationMode: 'external_auth';
    };

interface AuditFactBase {
  readonly orgId: string | null;
  readonly attribution: AuditAttribution;
  readonly action: string;
  readonly resourceType: string;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
  readonly correlationId: string | null;
  readonly dedupeKey?: string;
}

export type AppendAuditFactInput = AuditFactBase &
  (
    | { readonly resourceId: string; readonly resourceRef?: never }
    | { readonly resourceId?: never; readonly resourceRef: string }
  );

export interface AuditWriter {
  append(
    executor: DatabaseExecutor,
    input: AppendAuditFactInput,
  ): Promise<void>;
}

/** For a change that records a fact for each of many records at once. */
export interface BulkAuditWriter extends AuditWriter {
  /** One statement for every fact; an empty list writes nothing. */
  appendMany(
    executor: DatabaseExecutor,
    inputs: readonly AppendAuditFactInput[],
  ): Promise<void>;
}

function attributionColumns(attribution: AuditAttribution) {
  if (attribution.caller.type === 'user') {
    return {
      actor_type: attribution.caller.type,
      actor_user_id: attribution.caller.userId,
      actor_ref: null,
      authority_user_id: attribution.authorityUserId,
      authentication_mode: attribution.authenticationMode,
    } as const;
  }

  return {
    actor_type: attribution.caller.type,
    actor_user_id: null,
    actor_ref: attribution.caller.ref,
    authority_user_id: attribution.authorityUserId,
    authentication_mode: attribution.authenticationMode,
  } as const;
}

function auditRow(input: AppendAuditFactInput): AuditEventInsert {
  return {
    org_id: input.orgId,
    ...attributionColumns(input.attribution),
    action: input.action,
    resource_type: input.resourceType,
    resource_id: input.resourceId ?? null,
    resource_ref: input.resourceRef ?? null,
    // A connected app's every fact says how it connected (§13).
    metadata: {
      ...input.metadata,
      ...(input.attribution.caller.type === 'app'
        ? { interface: input.attribution.caller.interface }
        : {}),
    },
    correlation_id: input.correlationId,
    dedupe_key: input.dedupeKey ?? null,
  };
}

export const auditWriter: BulkAuditWriter = {
  append: (executor, input) => insertAuditEvent(executor, auditRow(input)),
  appendMany: (executor, inputs) =>
    insertAuditEvents(executor, inputs.map(auditRow)),
};
