import { z } from 'zod';

export const USER_STATUSES = ['active', 'disabled'] as const;
export const ORGANIZATION_STATUSES = [
  'pending_setup',
  'active',
  'disabled',
] as const;
export const ORGANIZATION_ROLES = ['admin', 'member'] as const;
export const ORGANIZATION_PLAN_TIERS = [
  'free',
  'pay_as_you_go',
  'custom',
] as const;
export const ONBOARDING_STEPS = ['researching', 'generating', 'done'] as const;
export const MEMBERSHIP_STATUSES = ['active', 'inactive'] as const;
export const INTERNAL_INVITATION_STATUSES = [
  'issuing',
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
  'failed',
] as const;
export const PUBLIC_INVITATION_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
] as const;
export const AUDIT_ACTOR_TYPES = [
  'user',
  'support',
  'agent',
  'app',
  'system',
  'external_auth',
  'api_key',
] as const;
export const AUTHENTICATION_MODES = [
  'direct_user',
  'impersonated_user',
  'claimed_agent',
  'connected_app',
  'system',
  'external_auth',
  'api_key',
] as const;
export const AUTH_SYNC_STATUSES = [
  'pending',
  'in_progress',
  'outcome_unknown',
  'succeeded',
  'failed',
] as const;
export const NONTERMINAL_AUTH_SYNC_STATUSES = [
  'pending',
  'in_progress',
  'outcome_unknown',
] as const;
export const AUTH_SYNC_INITIATORS = [
  'user',
  'support',
  'agent',
  'system',
] as const;
export const AUTH_SYNC_RESOURCES = [
  'user',
  'organization',
  'membership',
  'invitation',
] as const;
export const AUTH_SYNC_ACTIONS = [
  'organization_setup',
  'organization_rename',
  'membership_activate',
  'membership_promote',
  'membership_demote',
  'membership_deactivate',
  'invitation_issue',
  'invitation_accept',
  'invitation_decline',
  'invitation_revoke',
  'invitation_resend',
  'user_disable',
] as const;
export const AUTH_EVENT_TYPES = [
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
] as const;
export const AUTH_EVENT_RESULTS = [
  'applied',
  'ignored_stale',
  'ignored_unmapped',
  'ignored_unsupported',
  'reconciliation_scheduled',
] as const;
export const AUTH_SYNC_OUTCOMES = ['converged', 'pending', 'failed'] as const;
/** How a person was let in to create an organization while a code is asked for. */
export const SIGNUP_ADMISSION_SOURCES = [
  'invite_code',
  'invite_request',
] as const;
export const NOTIFICATION_DELIVERY_OUTCOMES = [
  'delivered',
  'suppressed',
] as const;

export const userStatusSchema = z.enum(USER_STATUSES);
export const organizationStatusSchema = z.enum(ORGANIZATION_STATUSES);
export const organizationRoleSchema = z.enum(ORGANIZATION_ROLES);
export const organizationPlanTierSchema = z.enum(ORGANIZATION_PLAN_TIERS);
export const membershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);
export const internalInvitationStatusSchema = z.enum(
  INTERNAL_INVITATION_STATUSES,
);
export const publicInvitationStatusSchema = z.enum(PUBLIC_INVITATION_STATUSES);
export const auditActorTypeSchema = z.enum(AUDIT_ACTOR_TYPES);
export const authenticationModeSchema = z.enum(AUTHENTICATION_MODES);
export const authSyncStatusSchema = z.enum(AUTH_SYNC_STATUSES);
export const nonterminalAuthSyncStatusSchema = z.enum(
  NONTERMINAL_AUTH_SYNC_STATUSES,
);
export const authSyncInitiatorSchema = z.enum(AUTH_SYNC_INITIATORS);
export const authSyncResourceSchema = z.enum(AUTH_SYNC_RESOURCES);
export const signupAdmissionSourceSchema = z.enum(SIGNUP_ADMISSION_SOURCES);
export const authSyncActionSchema = z.enum(AUTH_SYNC_ACTIONS);
export const authEventTypeSchema = z.enum(AUTH_EVENT_TYPES);
export const authEventResultSchema = z.enum(AUTH_EVENT_RESULTS);
export const authSyncOutcomeSchema = z.enum(AUTH_SYNC_OUTCOMES);
export const notificationDeliveryOutcomeSchema = z.enum(
  NOTIFICATION_DELIVERY_OUTCOMES,
);

export type UserStatus = z.infer<typeof userStatusSchema>;
export type OrganizationStatus = z.infer<typeof organizationStatusSchema>;
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;
export type OrganizationPlanTier = z.infer<typeof organizationPlanTierSchema>;
export type MembershipStatus = z.infer<typeof membershipStatusSchema>;
export type InternalInvitationStatus = z.infer<
  typeof internalInvitationStatusSchema
>;
export type PublicInvitationStatus = z.infer<
  typeof publicInvitationStatusSchema
>;
export type AuthSyncStatus = z.infer<typeof authSyncStatusSchema>;
export type AuthSyncAction = z.infer<typeof authSyncActionSchema>;
export type AuthSyncResource = z.infer<typeof authSyncResourceSchema>;
export type AuthSyncInitiator = z.infer<typeof authSyncInitiatorSchema>;
export type AuditActorType = z.infer<typeof auditActorTypeSchema>;
export type AuthenticationMode = z.infer<typeof authenticationModeSchema>;
export type AuthEventType = z.infer<typeof authEventTypeSchema>;
export type AuthEventResult = z.infer<typeof authEventResultSchema>;
