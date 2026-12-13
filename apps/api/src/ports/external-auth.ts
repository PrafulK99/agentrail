import type { VerifiedAuthEmailEvent } from './auth-email.js';

export const EXTERNAL_AUTH_ROLES = ['admin', 'member'] as const;
export const EXTERNAL_AUTH_MEMBERSHIP_STATUSES = [
  'active',
  'inactive',
  'pending',
] as const;
export const EXTERNAL_AUTH_INVITATION_STATUSES = [
  'pending',
  'accepted',
  'expired',
  'revoked',
] as const;

export type ExternalAuthRole = (typeof EXTERNAL_AUTH_ROLES)[number];
export type ExternalAuthMembershipStatus =
  (typeof EXTERNAL_AUTH_MEMBERSHIP_STATUSES)[number];
export type ExternalAuthInvitationStatus =
  (typeof EXTERNAL_AUTH_INVITATION_STATUSES)[number];

export interface ExternalAuthUser {
  externalAuthId: string;
  email: string;
  emailVerified: boolean;
  updatedAt: Date;
}

export interface ExternalAuthOrganization {
  externalAuthId: string;
  externalId: string | null;
  name: string;
  updatedAt: Date;
}

export interface CreateExternalAuthOrganization {
  externalId: string;
  name: string;
}

export interface UpdateExternalAuthOrganization {
  externalAuthId: string;
  name: string;
}

export interface ExternalAuthMembership {
  externalAuthId: string;
  externalOrgId: string;
  externalUserId: string;
  role: string;
  status: ExternalAuthMembershipStatus;
  updatedAt: Date;
}

export interface ListExternalAuthMemberships {
  externalOrgId: string;
  externalUserId?: string;
  statuses?: ExternalAuthMembershipStatus[];
}

export interface CreateExternalAuthMembership {
  externalOrgId: string;
  externalUserId: string;
  role: ExternalAuthRole;
}

export interface UpdateExternalAuthMembership {
  externalMembershipId: string;
  role: ExternalAuthRole;
}

export interface ExternalAuthInvitation {
  externalAuthId: string;
  externalOrgId: string | null;
  email: string;
  role: string | null;
  status: ExternalAuthInvitationStatus;
  issuedAt: Date;
  expiresAt: Date;
  inviterExternalUserId: string | null;
  acceptedExternalUserId: string | null;
  updatedAt: Date;
}

/**
 * An invitation with WorkOS's link that accepts it: what creating one
 * answers, and what reading one by its ID answers. Lists and events leave the
 * link out.
 */
export interface CreatedExternalAuthInvitation extends ExternalAuthInvitation {
  acceptanceUrl: string;
}

export type AcceptedExternalAuthInvitation = ExternalAuthInvitation;

export interface ListExternalAuthInvitations {
  externalOrgId: string;
  email?: string;
}

export interface CreateExternalAuthInvitation {
  externalOrgId: string;
  email: string;
  role: ExternalAuthRole;
  inviterExternalUserId?: string;
  expiresInDays: number;
}

export const EXTERNAL_AUTH_EVENT_TYPES = [
  'user.created',
  'user.updated',
  'user.deleted',
  'organization.created',
  'organization.updated',
  'organization.deleted',
  'organization_membership.created',
  'organization_membership.updated',
  'organization_membership.deleted',
  'invitation.created',
  'invitation.resent',
  'invitation.accepted',
  'invitation.revoked',
  'session.created',
  'session.revoked',
  'agent.registration.created',
  'agent.registration.claim.attempt.created',
  'agent.registration.claim.completed',
  'agent.registration.credential.issued',
  'agent.registration.refreshed',
  'agent.registration.organization.switched',
] as const;

export type ExternalAuthEventType = (typeof EXTERNAL_AUTH_EVENT_TYPES)[number];
export type ExternalAuthEventResource =
  | ExternalAuthUser
  | ExternalAuthOrganization
  | ExternalAuthMembership
  | ExternalAuthInvitation
  | ExternalAuthSessionLifecycle
  | ExternalAuthAgentRegistrationLifecycle;

export interface ExternalAuthSessionLifecycle {
  resourceType: 'session';
  externalAuthId: string;
  externalUserId: string;
  externalOrgId?: string;
  status: 'active' | 'expired' | 'revoked';
  impersonator: { email: string; reason: string } | null;
  /** The address and user agent the session began from, where WorkOS says. */
  ipAddress: string | null;
  userAgent: string | null;
  updatedAt: Date;
}

export interface ExternalAuthAgentRegistrationLifecycle {
  resourceType: 'agent_registration';
  externalAuthId: string;
  externalOrgId?: string;
  externalUserId?: string;
  status?: 'unverified' | 'verified' | 'expired' | 'revoked';
  kind?: 'anonymous' | 'service_auth' | 'identity_assertion';
  updatedAt: Date;
}

export interface VerifiedExternalAuthEvent {
  externalEventId: string;
  eventType: ExternalAuthEventType;
  createdAt: Date;
  resource: ExternalAuthEventResource;
}

export interface ListExternalAuthEvents {
  eventTypes: ExternalAuthEventType[];
  rangeStart: Date;
  rangeEnd: Date;
  after?: string;
  limit: number;
}

export interface ExternalAuthEventPage {
  events: VerifiedExternalAuthEvent[];
  after: string | null;
}

export interface VerifyExternalAuthWebhook {
  payload: Uint8Array;
  signature: string;
}

/**
 * Who people and organizations are, and the memberships and invitations that
 * join them: the directory every Core service writes through. Core's own
 * implementation keeps it in PostgreSQL (`modules/local-auth`); the hosted
 * product's mirrors it to WorkOS.
 */
export interface IdentityDirectory {
  getUser(externalUserId: string): Promise<ExternalAuthUser>;
  getOrganizationByExternalId(
    externalId: string,
  ): Promise<ExternalAuthOrganization | null>;
  createOrganization(
    input: CreateExternalAuthOrganization,
  ): Promise<ExternalAuthOrganization>;
  updateOrganization(
    input: UpdateExternalAuthOrganization,
  ): Promise<ExternalAuthOrganization>;
  listMemberships(
    input: ListExternalAuthMemberships,
  ): Promise<ExternalAuthMembership[]>;
  createMembership(
    input: CreateExternalAuthMembership,
  ): Promise<ExternalAuthMembership>;
  updateMembership(
    input: UpdateExternalAuthMembership,
  ): Promise<ExternalAuthMembership>;
  deactivateMembership(
    externalMembershipId: string,
  ): Promise<ExternalAuthMembership>;
  getInvitationByToken(token: string): Promise<ExternalAuthInvitation>;
  getInvitation(
    externalInvitationId: string,
  ): Promise<CreatedExternalAuthInvitation>;
  listInvitations(
    input: ListExternalAuthInvitations,
  ): Promise<ExternalAuthInvitation[]>;
  createInvitation(
    input: CreateExternalAuthInvitation,
  ): Promise<CreatedExternalAuthInvitation>;
  acceptInvitation(
    externalInvitationId: string,
  ): Promise<AcceptedExternalAuthInvitation>;
  revokeInvitation(
    externalInvitationId: string,
  ): Promise<ExternalAuthInvitation>;
  /** The name a connected app registered under, by its OAuth client ID. */
  connectApplicationName(clientId: string): Promise<string>;
}

/**
 * An outside identity provider's own record of the directory, read back:
 * its event stream and its signed webhooks. Only the hosted product has one
 * (WorkOS); where it is absent, Core registers no webhook route and runs no
 * reconciliation, because the directory is already local.
 */
export interface IdentityMirror {
  listEvents(input: ListExternalAuthEvents): Promise<ExternalAuthEventPage>;
  /**
   * A signed event the API acts on: a resource it projects, or a code or
   * link to email. Any other event type is `null`.
   */
  verifyWebhook(
    input: VerifyExternalAuthWebhook,
  ): Promise<VerifiedExternalAuthEvent | VerifiedAuthEmailEvent | null>;
}
