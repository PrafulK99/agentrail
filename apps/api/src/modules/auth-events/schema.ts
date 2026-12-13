import { z } from 'zod';

/** Where WorkOS posts its events, under the API's URL. */
export const WORKOS_WEBHOOK_PATH = '/webhooks/workos';

export const externalAuthWebhookHeadersSchema = z
  .object({
    'workos-signature': z.string().trim().min(1),
  })
  .passthrough();

export const emptyWebhookResponseSchema = z.undefined();

const authEventTypeSchema = z.enum([
  'user_created',
  'user_updated',
  'user_deleted',
  'organization_created',
  'organization_updated',
  'organization_deleted',
  'membership_created',
  'membership_updated',
  'membership_deleted',
  'invitation_created',
  'invitation_resent',
  'invitation_accepted',
  'invitation_revoked',
  'session_created',
  'session_revoked',
  'agent_registration_created',
  'agent_registration_claim_attempt_created',
  'agent_registration_claim_completed',
  'agent_registration_credential_issued',
  'agent_registration_refreshed',
  'agent_registration_organization_switched',
]);

const eventDataBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    externalEventId: z.string().trim().min(1).max(255),
    eventCreatedAt: z.iso.datetime({ offset: true }),
    resourceUpdatedAt: z.iso.datetime({ offset: true }),
    source: z.enum(['webhook', 'events_api']),
    externalResourceId: z.string().trim().min(1).max(255),
  })
  .strict();

const userEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum(['user_created', 'user_updated', 'user_deleted']),
  resourceType: z.literal('user'),
  projection: z
    .object({ email: z.email(), emailVerified: z.boolean() })
    .strict(),
});
const organizationEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum([
    'organization_created',
    'organization_updated',
    'organization_deleted',
  ]),
  resourceType: z.literal('organization'),
  projection: z
    .object({ externalId: z.string().nullable(), name: z.string().min(1) })
    .strict(),
});
const membershipEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum([
    'membership_created',
    'membership_updated',
    'membership_deleted',
  ]),
  resourceType: z.literal('membership'),
  externalOrgId: z.string().trim().min(1).max(255),
  externalUserId: z.string().trim().min(1).max(255),
  projection: z
    .object({
      status: z.enum(['active', 'inactive', 'pending']),
      role: z.string().trim().min(1).max(100),
    })
    .strict(),
});
const invitationEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum([
    'invitation_created',
    'invitation_resent',
    'invitation_accepted',
    'invitation_revoked',
  ]),
  resourceType: z.literal('invitation'),
  externalOrgId: z.string().trim().min(1).max(255).optional(),
  externalUserId: z.string().trim().min(1).max(255).optional(),
  projection: z
    .object({
      status: z.enum(['pending', 'accepted', 'expired', 'revoked']),
      role: z.string().trim().min(1).max(100).nullable(),
      email: z.email(),
      issuedAt: z.iso.datetime({ offset: true }),
      expiresAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
});
const sessionEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum(['session_created', 'session_revoked']),
  resourceType: z.literal('session'),
  externalOrgId: z.string().trim().min(1).max(255).optional(),
  externalUserId: z.string().trim().min(1).max(255),
  projection: z
    .object({
      status: z.enum(['active', 'expired', 'revoked']),
      impersonator: z
        .object({
          email: z.email(),
          reason: z.string().trim().min(1).max(2_000),
        })
        .strict()
        .nullable(),
    })
    .strict(),
});
const agentRegistrationEventDataSchema = eventDataBaseSchema.extend({
  eventType: z.enum([
    'agent_registration_created',
    'agent_registration_claim_attempt_created',
    'agent_registration_claim_completed',
    'agent_registration_credential_issued',
    'agent_registration_refreshed',
    'agent_registration_organization_switched',
  ]),
  resourceType: z.literal('agent_registration'),
  externalOrgId: z.string().trim().min(1).max(255).optional(),
  externalUserId: z.string().trim().min(1).max(255).optional(),
  projection: z
    .object({
      status: z
        .enum(['unverified', 'verified', 'expired', 'revoked'])
        .optional(),
      kind: z
        .enum(['anonymous', 'service_auth', 'identity_assertion'])
        .optional(),
    })
    .strict(),
});

export const authEventReceivedDataSchema = z.discriminatedUnion(
  'resourceType',
  [
    userEventDataSchema,
    organizationEventDataSchema,
    membershipEventDataSchema,
    invitationEventDataSchema,
    sessionEventDataSchema,
    agentRegistrationEventDataSchema,
  ],
);

export const authEventReceivedSchema = z
  .object({
    name: z.literal('argus/auth.event.received'),
    id: z.string().min(6),
    data: authEventReceivedDataSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.id !== `auth:${value.data.externalEventId}`) {
      context.addIssue({
        code: 'custom',
        message: 'event id must match external event id',
        path: ['id'],
      });
    }
    if (!authEventTypeSchema.options.includes(value.data.eventType)) {
      context.addIssue({
        code: 'custom',
        message: 'unsupported auth event type',
        path: ['data', 'eventType'],
      });
    }
  });

/**
 * The schema is the single definition of this contract. `id` widens to `string`
 * here; its exact `auth:${externalEventId}` relationship is enforced by the
 * superRefine above rather than by the static type, which no template-literal
 * type could check against a sibling field anyway.
 */
export type AuthEventReceived = z.infer<typeof authEventReceivedSchema>;
