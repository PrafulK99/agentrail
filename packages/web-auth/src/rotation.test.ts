import { describe, expect, it } from 'vitest';
import { RotationCoordinator } from './rotation';

class SessionRevokedError extends Error {}

describe('local session rotation', () => {
  it('coalesces parallel refreshes and switches using the successor credentials', async () => {
    const coordinator = new RotationCoordinator((sealed) => {
      const generation = sealed.replace('sealed-', '');
      return Promise.resolve({
        refreshToken: `refresh-${generation}`,
        csrfToken: `csrf-${generation}`,
      });
    });
    const gate = Promise.withResolvers<void>();
    const calls: Array<[string, string, string | undefined]> = [];
    let currentToken = 'refresh-0';
    let currentCsrf = 'csrf-0';
    let revoked = false;
    const rotate = async (
      session: { refreshToken: string; csrfToken: string },
      organizationId?: string,
    ) => {
      calls.push([session.refreshToken, session.csrfToken, organizationId]);
      await gate.promise;
      if (
        session.refreshToken !== currentToken ||
        session.csrfToken !== currentCsrf
      ) {
        revoked = true;
        throw new SessionRevokedError('Session revoked');
      }
      currentToken = `refresh-${calls.length}`;
      currentCsrf = `csrf-${calls.length}`;
      return {
        sealedSession: `sealed-${calls.length}`,
        organizationId: organizationId ?? null,
      };
    };
    const initial = { refreshToken: currentToken, csrfToken: currentCsrf };
    const first = coordinator.rotate(initial, rotate);
    const parallel = coordinator.rotate(initial, rotate);
    const switched = coordinator.rotate(initial, rotate, 'acme');
    gate.resolve();

    const [firstResult, parallelResult, switchResult] = await Promise.all([
      first,
      parallel,
      switched,
    ]);
    expect(firstResult).toBe(parallelResult);
    expect(firstResult).toBe(switchResult);
    expect(switchResult.organizationId).toBe('acme');
    expect(await coordinator.rotate(initial, rotate)).toBe(switchResult);
    expect(calls).toEqual([
      ['refresh-0', 'csrf-0', undefined],
      ['refresh-1', 'csrf-1', 'acme'],
    ]);
    expect(revoked).toBe(false);
  });
});
