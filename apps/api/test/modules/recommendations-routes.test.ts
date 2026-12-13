import Fastify from 'fastify';
import { validatorCompiler } from '@fastify/type-provider-zod';
import { describe, expect, it, vi } from 'vitest';

import { recommendationRoutes } from '../../src/modules/recommendations/routes.js';

const WORKSPACE = '01960000-0000-7000-8000-00000000a001';
const RECOMMENDATION = '01960000-0000-7000-8000-00000000a002';
const TEST = '01960000-0000-7000-8000-00000000a003';
const URL = `/v1/workspaces/${WORKSPACE}/recommendations/${RECOMMENDATION}`;

describe('recommendation launch routes', () => {
  // Fails if Recheck loses its human-session guard.
  it('requires a human session to start Recheck', async () => {
    const recheck = vi.fn(() => Promise.resolve({ testId: TEST, runs: 1 }));
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(() => (data) => JSON.stringify(data));
    app.decorate('requireOrganizationMember', () => Promise.resolve());
    app.decorate('requireHumanSession', async (request, reply) => {
      if (request.headers.authorization === 'Bearer claimed-agent')
        await reply.code(403).send({ code: 'FORBIDDEN' });
    });
    await app.register(recommendationRoutes, {
      service: {} as never,
      tests: { recheck, recheckEnded: vi.fn() },
    });
    try {
      const refused = await app.inject({
        method: 'POST',
        url: `${URL}/recheck`,
        headers: { authorization: 'Bearer claimed-agent' },
      });
      expect(refused.statusCode).toBe(403);
      expect(recheck).not.toHaveBeenCalled();
      const started = await app.inject({
        method: 'POST',
        url: `${URL}/recheck`,
      });
      expect(started.statusCode, started.body).toBe(202);
      expect(started.json()).toEqual({ testId: TEST, runs: 1 });
    } finally {
      await app.close();
    }
  });
});
