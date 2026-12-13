import { z } from 'zod';

import {
  canonicalUuidSchema,
  organizationPersonSchema,
  type OrganizationPeopleQuery,
  type OrganizationPeopleResponse,
} from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import {
  decodeOrderedKeysCursor,
  encodeOrderedKeysCursor,
  invalidCursor,
} from '../../domain/keyset-cursor.js';
import {
  countPeople,
  readPeoplePage,
  type PeopleBoundary,
} from './people-repository.js';
import type { MembershipWorkflowContext } from './service-types.js';

const CURSOR_NAMESPACE = 'organization_people';

const cursorKeys = z.tuple([
  z.string(),
  z.string(),
  z.enum(['member', 'invitation']),
  canonicalUuidSchema,
]);

function decodePage(
  ordering: string,
  encoded: string | undefined,
): {
  reverse: boolean;
  boundary?: PeopleBoundary;
} {
  const prefix = 'previous.';
  const reverse = encoded?.startsWith(prefix) ?? false;
  const cursor = decodeOrderedKeysCursor(
    CURSOR_NAMESPACE,
    { ordering, value: 'timestamp', keys: 4 },
    reverse ? encoded?.slice(prefix.length) : encoded,
  );
  if (!cursor) return { reverse };
  const keys = cursorKeys.safeParse(cursor.keys);
  if (!keys.success || typeof cursor.value !== 'string') return invalidCursor();
  const [name, email, kind, id] = keys.data;
  return {
    reverse,
    boundary: { timestamp: cursor.value, name, email, kind, id },
  };
}

export async function listPeople(
  { accessContext, database, now }: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  query: OrganizationPeopleQuery,
): Promise<OrganizationPeopleResponse> {
  const access = await accessContext.requireOrganization(
    database,
    identity.principal,
    orgId,
  );
  const includeInvitations = access.role === 'admin';
  const scope = {
    orgId: access.orgId,
    includeInvitations,
    now: now(),
    q: query.q,
  };
  const ordering = `${query.sort}.${query.status}`;
  const { reverse, boundary } = decodePage(ordering, query.cursor);

  const { totals, rows } = await database
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (tx) => ({
      totals: await countPeople(tx, scope),
      rows: await readPeoplePage(tx, scope, query, reverse, boundary),
    }));
  const counts = { active: 0, inactive: 0, pending: 0, history: 0 };
  for (const row of totals) counts[row.category] = Number(row.count);

  const more = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  if (reverse) page.reverse();
  type Row = (typeof page)[number];
  const encode = (row: Row) =>
    encodeOrderedKeysCursor(CURSOR_NAMESPACE, {
      ordering,
      value: row.sort_timestamp,
      keys: [row.sort_name, row.sort_email, row.kind, row.id],
    });

  const first = page.at(0);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const entity = {
        id: row.id,
        orgId: row.org_id,
        email: row.email,
        role: row.role,
        status: row.status,
      };
      const date = row.person_time.toISOString();
      return organizationPersonSchema.parse(
        row.kind === 'member'
          ? {
              kind: row.kind,
              entity: { ...entity, userId: row.user_id, createdAt: date },
            }
          : { kind: row.kind, entity: { ...entity, expiresAt: date } },
      );
    }),
    counts: {
      active: counts.active,
      inactive: counts.inactive,
      all: counts.active + counts.inactive + counts.pending + counts.history,
      current: counts.active + counts.pending,
      ...(includeInvitations
        ? { pending: counts.pending, history: counts.history }
        : {}),
    },
    nextCursor:
      last && (reverse ? boundary !== undefined : more) ? encode(last) : null,
    previousCursor:
      first && (reverse ? more : boundary !== undefined)
        ? `previous.${encode(first)}`
        : null,
  };
}
