import Fastify from 'fastify';
import { pino } from 'pino';
import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_EXECUTION_HEADER,
} from '@agentrail/simulation-tokens';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import {
  createSimulationPersonaService,
  PersonaAnswerValidationError,
} from '../../src/modules/simulation-persona/service.js';
import { simulationPersonaRoutes } from '../../src/modules/simulation-persona/routes.js';
import { createNoopTelemetry } from '../../src/observability/reporter.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';
import { schemaPlugin } from '../../src/plugins/schema.js';
import type { PersonaChooser } from '../../src/ports/simulation-persona.js';

/**
 * Page questions answered by `simulation-persona`: explicit `{ node: null }`
 * for `consent_button` succeeds with HTTP 200, while invalid JSON, wrong schema
 * shape (e.g. `{ node: -1 }` or `{ node: 0 }`), and absent nodes (e.g.
 * `{ node: 99 }` on an 18-node page) fail with distinct messages and safe
 * structured diagnostics — never leaking page text or field values.
 */

const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const EXECUTION_ID = '0195a000-0000-7000-8000-000000000001';
const SENSITIVE_PAGE_TEXT = 'Private OAuth Secret Scope Value';
const SENSITIVE_FIELD_VALUE = 'secret-user-input-value';

function pageWithNodes(count: number) {
  return {
    url: 'https://app.example.com/oauth/consent?token=secret-query',
    nodes: Array.from({ length: count }, (_, index) => ({
      n: index + 1,
      role: index === 0 ? 'heading' : 'textbox',
      name: `${SENSITIVE_PAGE_TEXT} ${String(index + 1)}`,
      value: `${SENSITIVE_FIELD_VALUE}-${String(index + 1)}`,
    })),
  };
}

function chooserReturning(text: string, requestId: string | null) {
  const chooser: PersonaChooser = {
    ask: () =>
      Promise.resolve({
        text,
        model: 'claude-haiku-5-5',
        requestId,
      }),
  };
  return chooser;
}

function makeService(chooser: PersonaChooser) {
  return createSimulationPersonaService({
    // `answerPage` never touches the database.
    database: {} as DatabaseRuntime['db'],
    model: '@cf/google/gemma-4-26b-a4b-it',
    lastTryMs: { words: 0, choice: 0 },
    chat: undefined,
    chooser,
    records: undefined,
    secrets: {
      snapshots: undefined,
      testCredentialKey: Buffer.alloc(32, 7),
      runTokenSecret: RUN_TOKEN_SECRET,
      gatewayBaseUrl: 'http://gateway.test:3002',
    },
  });
}

async function postConsentPage(
  modelText: string,
  providerRequestId: string | null,
  options?: {
    readonly nodeCount?: number;
    readonly acceptsNullNode?: boolean;
  },
) {
  const nodeCount = options?.nodeCount ?? 18;
  const service = makeService(chooserReturning(modelText, providerRequestId));
  const logs: Record<string, unknown>[] = [];
  const app = Fastify({
    loggerInstance: pino(
      { level: 'warn' },
      {
        write: (line: string) => {
          logs.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
    ),
  });
  await app.register(schemaPlugin);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry: createNoopTelemetry() });
  await app.register(simulationPersonaRoutes, {
    persona: {
      answer: (_executionId, request, signal, bounds) => {
        if (!('purpose' in request)) {
          throw new Error('expected a page request');
        }
        return service.answerPage(request, signal, bounds);
      },
      answerPage: (page, signal, bounds) =>
        service.answerPage(page, signal, bounds),
      recordUnanswered: () => Promise.resolve(),
    },
    runTokenSecret: RUN_TOKEN_SECRET,
    deadlineMs: 5_000,
  });

  try {
    const response = await app.inject({
      method: 'POST',
      url: '/internal/simulations/persona',
      headers: {
        'content-type': 'application/json',
        'x-argus-gateway-stamp': mintSimulationGatewayStamp({
          secret: RUN_TOKEN_SECRET,
          issuedAt: new Date(),
        }),
        [SIMULATION_GATEWAY_EXECUTION_HEADER]: EXECUTION_ID,
      },
      payload: {
        purpose: 'consent_button',
        page: pageWithNodes(nodeCount),
        ...(options?.acceptsNullNode === undefined
          ? {}
          : { acceptsNullNode: options.acceptsNullNode }),
      },
    });
    return { response, logs };
  } finally {
    await app.close();
  }
}

describe('simulation persona page validation', () => {
  // Fails if someone refuses `{ node: null }` in `@agentrail/contracts`, `service.ts`,
  // or the route response schema when the caller advertises `acceptsNullNode: true`.
  it('returns HTTP 200 { node: null } when the caller advertises acceptsNullNode: true', async () => {
    const { response, logs } = await postConsentPage(
      '{"node":null}',
      'req_null_1',
      { acceptsNullNode: true },
    );

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toStrictEqual({ node: null });
    expect(logs).toEqual([]);
  });

  // Fails if someone returns HTTP 200 `{ node: null }` to an older runner or
  // base image that omits `acceptsNullNode` (whose strict integer-only schema
  // would throw ZodError -> runner_failed) or breaks positive-node answers for
  // older callers.
  it('preserves HTTP 502 on { node: null } for legacy callers omitting acceptsNullNode while returning 200 for positive nodes', async () => {
    const omitted = await postConsentPage('{"node":null}', 'req_null_legacy');
    expect(omitted.response.statusCode, omitted.response.body).toBe(502);
    expect(
      omitted.response.json<{ code: string; message: string }>(),
    ).toMatchObject({
      code: 'UPSTREAM_REJECTED',
      message:
        'The persona could not answer: no approval button was found on the page.',
    });

    const explicitFalse = await postConsentPage(
      '{"node":null}',
      'req_null_false',
      { acceptsNullNode: false },
    );
    expect(explicitFalse.response.statusCode, explicitFalse.response.body).toBe(
      502,
    );

    // Direct `answerPage` (used by `/internal/simulations/inspections/persona`)
    // obeys the same rolling-deploy compatibility gate.
    const inspectionLegacy = await makeService(
      chooserReturning('{"node":null}', 'req_inspect_legacy'),
    ).answerPage(
      { purpose: 'consent_button', page: pageWithNodes(3) },
      undefined,
      { answerBy: Date.now() + 5_000, onRefusal: () => undefined },
    );
    expect(inspectionLegacy).toMatchObject({
      kind: 'failed',
      reason:
        'The persona could not answer: no approval button was found on the page.',
    });

    const positiveLegacy = await postConsentPage(
      '{"node":4}',
      'req_pos_legacy',
    );
    expect(
      positiveLegacy.response.statusCode,
      positiveLegacy.response.body,
    ).toBe(200);
    expect(positiveLegacy.response.json()).toStrictEqual({ node: 4 });
  });

  // Fails if someone collapses schema-shape rejections back into "was not one it
  // was offered", drops safe diagnostics (providerRequestId, issueKind,
  // nodeCount), or leaks the rejected numeric node / page text / field values.
  it('rejects { node: -987654 } with distinct invalid_shape failure and never logs the rejected node value', async () => {
    const { response, logs } = await postConsentPage(
      '{"node":-987654}',
      'req_neg_1',
      { nodeCount: 18, acceptsNullNode: true },
    );

    expect(response.statusCode, response.body).toBe(502);
    const body = response.json<{ code: string; message: string }>();
    expect(body.code).toBe('UPSTREAM_REJECTED');
    expect(body.message).toBe(
      'The persona could not answer: its consent_button answer did not match the expected schema.',
    );
    expect(body.message).not.toContain('not one it was offered');

    const warn = logs.find((entry) => entry.msg === 'persona failed');
    expect(warn).toMatchObject({
      err: {
        type: 'PersonaAnswerValidationError',
        question: 'consent_button',
        issueKind: 'invalid_shape',
        providerRequestId: 'req_neg_1',
        nodeCount: 18,
      },
    });
    expect(warn?.err).not.toHaveProperty('node');
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('-987654');
    expect(serializedLogs).not.toContain(SENSITIVE_PAGE_TEXT);
    expect(serializedLogs).not.toContain(SENSITIVE_FIELD_VALUE);
  });

  // Fails if someone maps invalid JSON to the same schema-mismatch or
  // "not one it was offered" message, or drops providerRequestId / nodeCount.
  it('rejects invalid JSON with distinct invalid_json failure and safe diagnostics', async () => {
    const { response, logs } = await postConsentPage(
      `not valid json ${SENSITIVE_PAGE_TEXT}`,
      'req_bad_json',
      { nodeCount: 18, acceptsNullNode: true },
    );

    expect(response.statusCode, response.body).toBe(502);
    const body = response.json<{ message: string }>();
    expect(body.message).toBe(
      'The persona could not answer: its consent_button answer was not valid JSON.',
    );
    expect(body.message).not.toContain('not one it was offered');
    expect(body.message).not.toContain('expected schema');

    const warn = logs.find((entry) => entry.msg === 'persona failed');
    expect(warn).toMatchObject({
      err: {
        type: 'PersonaAnswerValidationError',
        question: 'consent_button',
        issueKind: 'invalid_json',
        providerRequestId: 'req_bad_json',
        nodeCount: 18,
      },
    });
    expect(warn?.err).not.toHaveProperty('node');
    expect(JSON.stringify(logs)).not.toContain(SENSITIVE_PAGE_TEXT);
    expect(JSON.stringify(logs)).not.toContain(SENSITIVE_FIELD_VALUE);
  });

  // Fails if someone stops checking that the returned node exists on the page,
  // drops absent_node diagnostics (nodeCount, providerRequestId), or leaks the
  // rejected numeric node (which could carry PII or an account ID) into logs.
  it('rejects { node: 987654 } on an 18-node page with distinct absent_node failure and never logs the rejected node value', async () => {
    const { response, logs } = await postConsentPage(
      '{"node":987654}',
      'req_absent_99',
      { nodeCount: 18, acceptsNullNode: true },
    );

    expect(response.statusCode, response.body).toBe(502);
    const body = response.json<{ message: string }>();
    expect(body.message).toBe(
      'The persona could not answer: it named a node the page does not have.',
    );

    const warn = logs.find((entry) => entry.msg === 'persona failed');
    expect(warn).toMatchObject({
      err: {
        type: 'PersonaAnswerValidationError',
        question: 'consent_button',
        issueKind: 'absent_node',
        providerRequestId: 'req_absent_99',
        nodeCount: 18,
      },
    });
    expect(warn?.err).not.toHaveProperty('node');
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('987654');
    expect(serializedLogs).not.toContain(SENSITIVE_PAGE_TEXT);
    expect(serializedLogs).not.toContain(SENSITIVE_FIELD_VALUE);
  });

  // Fails if someone validates page answers against the broad union schema
  // instead of the purpose-specific schema (a `signed_in` payload would pass
  // on a `consent_button` request), or leaks non-numeric `node` text into logs.
  it('rejects cross-purpose answers and omits any node field from diagnostics', async () => {
    const crossPurpose = await makeService(
      chooserReturning('{"state":"signed_in"}', 'req_wrong_purpose'),
    ).answerPage(
      {
        purpose: 'consent_button',
        page: pageWithNodes(3),
        acceptsNullNode: true,
      },
      undefined,
      { answerBy: Date.now() + 5_000, onRefusal: () => undefined },
    );
    expect(crossPurpose.kind).toBe('failed');
    if (crossPurpose.kind !== 'failed') return;
    expect(crossPurpose.error).toBeInstanceOf(PersonaAnswerValidationError);
    expect(crossPurpose.error).toMatchObject({
      issueKind: 'invalid_shape',
      question: 'consent_button',
      providerRequestId: 'req_wrong_purpose',
      nodeCount: 3,
    });

    const stringNode = await makeService(
      chooserReturning(
        JSON.stringify({ node: SENSITIVE_PAGE_TEXT }),
        'req_str_node',
      ),
    ).answerPage(
      {
        purpose: 'consent_button',
        page: pageWithNodes(3),
        acceptsNullNode: true,
      },
      undefined,
      { answerBy: Date.now() + 5_000, onRefusal: () => undefined },
    );
    expect(stringNode.kind).toBe('failed');
    if (stringNode.kind !== 'failed') return;
    expect(stringNode.error).toBeInstanceOf(PersonaAnswerValidationError);
    expect(stringNode.error).not.toHaveProperty('node');
    expect(JSON.stringify(stringNode)).not.toContain(SENSITIVE_PAGE_TEXT);
  });
});
