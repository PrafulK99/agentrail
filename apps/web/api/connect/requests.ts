import {
  connectFinishSchema,
  connectRequestSchema,
  type ConnectApproveRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';

function requestPath(uid: string) {
  return `/v1/connect/requests/${encodeURIComponent(uid)}`;
}

/** What an app asking to connect wants, and the person's organizations. */
export const getConnectRequest = (api: Api, uid: string, signal: AbortSignal) =>
  api(requestPath(uid), connectRequestSchema, { signal });

export const approveConnectRequest = (
  api: Api,
  uid: string,
  body: ConnectApproveRequest,
) =>
  api(`${requestPath(uid)}/approve`, connectFinishSchema, {
    method: 'POST',
    body,
  });

export const denyConnectRequest = (api: Api, uid: string) =>
  api(`${requestPath(uid)}/deny`, connectFinishSchema, { method: 'POST' });
