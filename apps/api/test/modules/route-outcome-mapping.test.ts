import Fastify, { type FastifyInstance } from 'fastify';
import { validatorCompiler } from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';

import { invitationRoutes } from '../../src/modules/invitations/routes.js';

/**
 * Pins the HTTP status and body each domain outcome maps to.
 *
 * The services name what happened; the routes decide what that means over
 * HTTP. `switch-exhaustiveness-check` proves every outcome has an arm, but it
 * cannot prove an arm sends the right status -- swapping two `reply.code`
 * calls compiles. These tests are what catches that.
 *
 * No database: the services are stubbed, so this runs in milliseconds and
 * fails for exactly one reason.
 */

const identity = {
  userId: '11111111-1111-4111-8111-111111111111',
  principal: {
    externalAuthUserId: 'external-user-route-mapping',
    email: 'person@example.com',
  },
};

async function appWith(
  register: (app: FastifyInstance) => unknown,
): Promise<FastifyInstance> {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  // A pass-through serializer rather than the enforcing zod one. Response
  // shape is enforced in production and covered by the integration suites;
  // isolating the status mapping here means these tests fail for exactly one
  // reason and need no deep fixtures. The body is asserted to be the value the
  // service returned, which catches an arm sending `outcome.operation` where
  // it means `outcome.invitation` -- a swap the status alone would hide.
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  // The real decorators come from plugins this test deliberately does not
  // load: it is the outcome-to-status mapping under test, not authentication.
  app.decorate('requireActiveIdentity', () => Promise.resolve());
  app.decorate('requireOrganizationAdmin', () => Promise.resolve());
  app.decorate('requireAuthToken', () => Promise.resolve());
  app.decorate('requireHumanSession', () => Promise.resolve());
  app.decorate('rateLimit', () => () => Promise.resolve());
  app.decorateRequest('identityContext', null);
  app.decorateRequest('principal', null);
  app.addHook('onRequest', (request, _reply, done) => {
    Object.assign(request, {
      identityContext: identity,
      principal: identity.principal,
    });
    done();
  });
  await register(app);
  await app.ready();
  return app;
}

const operationBody = {
  operationId: '22222222-2222-4222-8222-222222222222',
  status: 'succeeded',
  resourceType: 'invitation',
  resourceId: '33333333-3333-4333-8333-333333333333',
};
const pendingBody = {
  operationId: '22222222-2222-4222-8222-222222222222',
  status: 'in_progress',
};
const headers = { 'idempotency-key': 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
const invitationId = '55555555-5555-4555-8555-555555555555';

describe('invitation route outcome mapping', () => {
  it.each([
    ['pending', 202, { kind: 'pending', operation: pendingBody }],
  ] as const)('accept -> %s -> %i', async (_kind, status, outcome) => {
    const app = await appWith((instance) =>
      instance.register(invitationRoutes, {
        invitationService: {
          accept: () => Promise.resolve(outcome),
        } as never,
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/v1/invitations/accept',
      headers,
      payload: { token: 'invitation-token' },
    });

    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual(Object.values(outcome)[1]);
    await app.close();
  });

  it.each([
    [
      'restricted',
      200,
      { kind: 'restricted', invitation: { id: invitationId } },
    ],
    ['replayed', 200, { kind: 'replayed', operation: operationBody }],
  ] as const)('decline -> %s -> %i', async (_kind, status, outcome) => {
    const app = await appWith((instance) =>
      instance.register(invitationRoutes, {
        invitationService: {
          decline: () => Promise.resolve(outcome),
        } as never,
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: `/v1/invitations/${invitationId}/decline`,
      headers,
    });

    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual(Object.values(outcome)[1]);
    await app.close();
  });
});
