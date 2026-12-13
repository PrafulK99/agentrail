'use server';
import { LocalAuthError } from '@agentrail/web-auth/local-api';
import { webAuth, withSession } from '@edition/auth-adapter';
import { organizationSwitchRequestSchema } from '@agentrail/contracts';
import {
  prepareOrganizationSwitch,
  validateOrganizationSwitch,
} from '../../api/context/requests';
import { serverApiRequest } from '../../api/server';
import { ApiError } from '../../api/errors';
import { errorMessage } from '../api-error-message';
import { authCopy } from '../../features/auth/copy';

export async function switchOrganization(targetOrgId: string) {
  const input = organizationSwitchRequestSchema.safeParse({ targetOrgId });
  if (!input.success)
    return { ok: false as const, message: authCopy.error.description };
  try {
    const session = await withSession();
    if (!session.user)
      return { ok: false as const, message: authCopy.error.description };
    const preparation = await prepareOrganizationSwitch(
      (path, schema, options) =>
        serverApiRequest(session.accessToken, path, schema, options),
      input.data.targetOrgId,
    );
    const changed = session.organizationId !== preparation.externalAuthOrgId;
    const rotated = changed
      ? await webAuth().refreshSession(preparation.externalAuthOrgId)
      : session;
    if (!rotated.user)
      return { ok: false as const, message: authCopy.error.description };
    await validateOrganizationSwitch(
      (path, schema, options) =>
        serverApiRequest(rotated.accessToken, path, schema, options),
      preparation.orgId,
      preparation.workspaceId,
    );
    return { ok: true as const, changed };
  } catch (error) {
    // The Argus API refusing or not answering, and local auth refusing to renew the
    // session, are expected and become the message. Anything else is a defect,
    // thrown so Next.js logs it on the server.
    if (error instanceof ApiError || error instanceof LocalAuthError)
      return { ok: false as const, message: errorMessage(error) };
    throw error;
  }
}
