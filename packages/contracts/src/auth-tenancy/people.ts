import { z } from 'zod';

import {
  cursorSchema,
  paginationQuerySchema,
  searchTextSchema,
} from './common.js';
import { invitationSummarySchema } from './invitations.js';
import { organizationMemberSummarySchema } from './memberships.js';

export const organizationPeopleQuerySchema = paginationQuerySchema
  .extend({
    status: z
      .enum(['all', 'current', 'active', 'inactive', 'pending', 'history'])
      .default('current'),
    q: searchTextSchema.optional(),
    sort: z.enum(['name', 'newest']).default('name'),
  })
  .meta({ id: 'OrganizationPeopleQuery' });

export const organizationPersonSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('member'),
    entity: organizationMemberSummarySchema,
  }),
  z.strictObject({
    kind: z.literal('invitation'),
    entity: invitationSummarySchema,
  }),
]);

const count = z.number().int().nonnegative();
export const organizationPeopleResponseSchema = z
  .strictObject({
    items: z.array(organizationPersonSchema),
    counts: z.strictObject({
      all: count,
      current: count,
      active: count,
      inactive: count,
      pending: count.optional(),
      history: count.optional(),
    }),
    nextCursor: cursorSchema.nullable(),
    previousCursor: cursorSchema.nullable(),
  })
  .meta({ id: 'OrganizationPeopleResponse' });

export type OrganizationPeopleQuery = z.infer<
  typeof organizationPeopleQuerySchema
>;
export type OrganizationPeopleResponse = z.infer<
  typeof organizationPeopleResponseSchema
>;
