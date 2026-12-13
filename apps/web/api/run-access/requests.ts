import {
  accessReadResponseSchema,
  brandVaultResponseSchema,
  testCredentialListResponseSchema,
  testCredentialSchema,
  testCredentialPutRequestSchema,
  testCredentialDeletionResponseSchema,
  type TestCredentialPutRequest,
} from '@agentrail/contracts';
import { z } from 'zod';
import type { Api } from '../client';
function path(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/test-credentials`;
}
export function listTestCredentials(
  api: Api,
  workspaceId: string,
  cursor: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  return api(
    `${path(workspaceId)}?${query.toString()}`,
    testCredentialListResponseSchema,
    { signal },
  );
}
export const getCredentialSurfaces = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/brand-vault`,
    brandVaultResponseSchema,
    { signal },
  );
export const putTestCredential = (
  api: Api,
  workspaceId: string,
  surfaceEntityId: string,
  input: TestCredentialPutRequest,
) =>
  api(
    `${path(workspaceId)}/${encodeURIComponent(surfaceEntityId)}`,
    testCredentialSchema,
    { method: 'PUT', body: testCredentialPutRequestSchema.parse(input) },
  );
export const deleteTestCredential = (
  api: Api,
  workspaceId: string,
  surfaceEntityId: string,
) =>
  api(
    `${path(workspaceId)}/${encodeURIComponent(surfaceEntityId)}`,
    testCredentialDeletionResponseSchema,
    { method: 'DELETE' },
  );

const workspacePath = (workspaceId: string) =>
  `/v1/workspaces/${encodeURIComponent(workspaceId)}`;

/** Whether Agentrail got into the workspace's product (Admins only). */
export const getAccess = (api: Api, workspaceId: string, signal: AbortSignal) =>
  api(`${workspacePath(workspaceId)}/access`, accessReadResponseSchema, {
    signal,
  });

/** Closes the sign-up ask until getting in is refused again. */
export const dismissSignUpAsk = (api: Api, workspaceId: string) =>
  api(
    `${workspacePath(workspaceId)}/onboarding/sign-up-ask/dismiss`,
    accessReadResponseSchema,
    { method: 'POST' },
  );

const inviteSentResponseSchema = z.strictObject({
  state: z.literal('still_trying'),
});

/**
 * Getting in runs again: "I've sent the invite" after a refusal (it reads
 * the invitation and follows it), or "Try again" after an error of ours.
 */
export const startGettingIn = (api: Api, workspaceId: string) =>
  api(
    `${workspacePath(workspaceId)}/access/getting-in`,
    inviteSentResponseSchema,
    { method: 'POST', body: {} },
  );
