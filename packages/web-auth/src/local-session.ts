import { createLocalAuthApi, type ClientAddress } from './local-api';
import { RotationCoordinator } from './rotation';
import { InvalidSealedSessionError, sealSession, unsealSession } from './seal';

export function createLocalSessionAdapter(
  origin: string,
  clientAddress?: ClientAddress,
) {
  const api = createLocalAuthApi(origin, clientAddress);
  const rotation = new RotationCoordinator(async (sealed) => {
    const session = await unsealSession(sealed);
    if (!session)
      throw new InvalidSealedSessionError(
        'Rotated session could not be opened',
      );
    return session;
  });

  return {
    ...api,
    async login(input: { email: string; password: string }) {
      return sealSession({ ...(await api.login(input)), email: input.email });
    },
    async refresh(sealed: string, organizationId?: string) {
      const session = await unsealSession(sealed);
      if (!session) return null;
      return rotation.rotate(
        session,
        async (current, organization) => {
          const next = await api.refresh(current, organization);
          return {
            sealedSession: await sealSession({ ...next, email: session.email }),
            organizationId: next.organizationId,
          };
        },
        organizationId,
      );
    },
    async logout(sealed: string) {
      const session = await unsealSession(sealed);
      if (session) await api.logout(session);
    },
  };
}
