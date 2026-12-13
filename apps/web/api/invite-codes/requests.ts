import {
  inviteRequestStateSchema,
  myInviteCodeSchema,
  myInviteCodeStateSchema,
  signupAdmissionSchema,
} from '@agentrail/contracts';
import type { Api } from '../client';

export const redeemInviteCode = (api: Api, code: string) =>
  api('/v1/me/invite-code-redemptions', signupAdmissionSchema, {
    method: 'POST',
    body: { code },
  });

export const getInviteRequest = (api: Api, signal: AbortSignal) =>
  api('/v1/me/invite-request', inviteRequestStateSchema, { signal });

export const requestInvite = (api: Api) =>
  api('/v1/me/invite-request', inviteRequestStateSchema, { method: 'POST' });

export const getMyInviteCode = (api: Api, signal: AbortSignal) =>
  api('/v1/me/invite-code', myInviteCodeStateSchema, { signal });

export const createMyInviteCode = (api: Api) =>
  api('/v1/me/invite-code', myInviteCodeSchema, { method: 'POST' });
