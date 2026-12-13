import type { OrganizationPeopleQuery } from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { containsPattern } from '../../domain/like-pattern.js';

interface PeopleScope {
  orgId: string;
  includeInvitations: boolean;
  now: Date;
  q: string | undefined;
}

export interface PeopleBoundary {
  timestamp: string;
  name: string;
  email: string;
  kind: string;
  id: string;
}

type Category = 'active' | 'inactive' | 'pending' | 'history';

function matchingPeople(db: DatabaseExecutor, scope: PeopleScope) {
  const members = db
    .selectFrom('organization_memberships as membership')
    .innerJoin('users', 'users.id', 'membership.user_id')
    .select([
      'membership.id',
      'membership.org_id',
      sql<string | null>`membership.user_id`.as('user_id'),
      'membership.role',
      'users.email',
      'membership.created_at as person_time',
      sql<string>`membership.status::text`.as('status'),
      sql<Category>`membership.status::text`.as('category'),
      sql<'member' | 'invitation'>`'member'::text`.as('kind'),
    ])
    .where('membership.org_id', '=', scope.orgId);

  const invitations = db
    .selectFrom('organization_invitations as invitation')
    .select([
      'invitation.id',
      'invitation.org_id',
      sql<string | null>`null::uuid`.as('user_id'),
      'invitation.role',
      'invitation.email',
      'invitation.expires_at as person_time',
      sql<string>`case when invitation.status = 'pending' and invitation.expires_at <= ${scope.now}
        then 'expired' else invitation.status::text end`.as('status'),
      sql<Category>`case when invitation.status = 'pending' and invitation.expires_at > ${scope.now}
        then 'pending' else 'history' end`.as('category'),
      sql<'member' | 'invitation'>`'invitation'::text`.as('kind'),
    ])
    .where('invitation.org_id', '=', scope.orgId)
    .where('invitation.status', 'not in', ['issuing', 'failed'])
    .where('invitation.expires_at', 'is not', null)
    .$narrowType<{ person_time: Date }>();
  // Local user records currently carry email only, so the display-name
  // fallback and the email sort key are both the folded email.
  let people = db.selectFrom(
    (scope.includeInvitations ? members.unionAll(invitations) : members).as(
      'person',
    ),
  );
  if (scope.q !== undefined) {
    people = people.where('person.email', 'ilike', containsPattern(scope.q));
  }
  return people;
}

export function countPeople(db: DatabaseExecutor, scope: PeopleScope) {
  return matchingPeople(db, scope)
    .select('person.category')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .groupBy('person.category')
    .execute();
}

export function readPeoplePage(
  db: DatabaseExecutor,
  scope: PeopleScope,
  query: OrganizationPeopleQuery,
  reverse: boolean,
  boundary: PeopleBoundary | undefined,
) {
  const direction = reverse ? 'desc' : 'asc';
  const afterName = reverse ? sql`<` : sql`>`;
  const afterTime = reverse ? sql`>` : sql`<`;
  const name = sql<string>`lower(person.email)`;
  const email = sql<string>`lower(person.email)`;
  let rows = matchingPeople(db, scope)
    .selectAll('person')
    .select([
      name.as('sort_name'),
      email.as('sort_email'),
      sql<string>`to_char(person.person_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
        'sort_timestamp',
      ),
    ]);
  if (query.status === 'current') {
    rows = rows.where('person.category', 'in', ['active', 'pending']);
  } else if (query.status !== 'all') {
    rows = rows.where('person.category', '=', query.status);
  }
  if (boundary) {
    const compareName = sql<boolean>`(${name}, ${email}, person.kind, person.id) ${afterName}
      (${boundary.name}, ${boundary.email}, ${boundary.kind}, ${boundary.id}::uuid)`;
    rows = rows.where(
      query.sort === 'newest'
        ? sql<boolean>`(person.person_time ${afterTime} ${boundary.timestamp}::timestamptz
           or (person.person_time = ${boundary.timestamp}::timestamptz and ${compareName}))`
        : compareName,
    );
  }
  if (query.sort === 'newest') {
    rows = rows.orderBy('person.person_time', reverse ? 'asc' : 'desc');
  }
  return rows
    .orderBy(name, direction)
    .orderBy(email, direction)
    .orderBy('person.kind', direction)
    .orderBy('person.id', direction)
    .limit(query.limit + 1)
    .execute();
}
