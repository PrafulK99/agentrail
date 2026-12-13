import {
  pendingInvitationListResponseSchema,
  invitationResponseSchema,
  invitationAcceptanceResponseSchema,
  invitationLinkSchema,
  type InvitationCreateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import type { CommandExecutor } from '../commands/use-command';
export type InvitationAction = 'resend' | 'revoke' | 'decline';
export const getPersonalInvitations = (
  api: Api,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/invitations/pending${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    pendingInvitationListResponseSchema,
    { signal },
  );
export const createInvitation = (
  execute: CommandExecutor,
  orgId: string,
  values: InvitationCreateRequest,
) =>
  execute(`/v1/organizations/${orgId}/invitations`, invitationResponseSchema, {
    method: 'POST',
    body: values,
  });
export const changeInvitation = (
  execute: CommandExecutor,
  orgId: string,
  invitationId: string,
  action: InvitationAction,
) =>
  execute(
    action === 'decline'
      ? `/v1/invitations/${invitationId}/decline`
      : `/v1/organizations/${orgId}/invitations/${invitationId}/${action}`,
    invitationResponseSchema,
    { method: 'POST' },
  );
export const acceptInvitation = (execute: CommandExecutor, token: string) =>
  execute('/v1/invitations/accept', invitationAcceptanceResponseSchema, {
    method: 'POST',
    body: { token },
  });

// The link the invitation email carries, read on request and never stored.
export const getInvitationLink = (
  api: Api,
  orgId: string,
  invitationId: string,
) =>
  api(
    `/v1/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(invitationId)}/link`,
    invitationLinkSchema,
  );
