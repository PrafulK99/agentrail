import type { WorkflowStep } from '@agentrail/contracts';
import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import {
  alertJobsOf,
  matchJourney,
  type AlertJob,
  type JourneyOutcome,
} from '../../src/modules/journey-alerts/matcher.js';
import {
  buildOutsideBreakdown,
  classifyOutsideRequest,
} from '../../src/modules/journey-alerts/outside-reason.js';

const START = 1_763_215_200_000;
const FACT = '0196a1f2-7c3e-7a10-8b2d-4f5e6a7b8c9d';

/** A stored step, as the collector hands it on: every field the engine names. */
function step(
  index: number,
  http: {
    method: string;
    host: string;
    path: string;
    status: number;
    tool?: string;
  },
  overrides: Record<string, unknown> = {},
): LinkageEvent {
  return linkageEventSchema.parse({
    schemaVersion: 1,
    id: `event-${String(index)}`,
    tenant: 'ws_r1',
    surface: 'http',
    kind: 'http.request',
    start: START + index * 1_000,
    end: START + index * 1_000 + 80,
    observedAt: START + index * 1_000 + 200,
    hashKeyId: null,
    clock: 'backend',
    emittedBy: 'argus',
    resource: { serviceName: 'mailer-api', serviceInstanceId: null },
    span: null,
    session: null,
    http: {
      location: null,
      contentType: 'application/json',
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
      ...http,
    },
    actor: {
      egress: 'egress-1',
      userAgent: 'claude-cli/2.0.14 (external, cli)',
      client: null,
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    redactions: [],
    ...overrides,
  });
}

function requestStep(
  key: string,
  method: string,
  path: string,
  host = 'api.mailer.test',
): WorkflowStep {
  return {
    key,
    title: key,
    cites: [FACT],
    alternatives: [
      {
        key: `${key}_api`,
        surface: 'api',
        match: { kind: 'request', method, host, path },
      },
    ],
  };
}

/** "Send a first email": workflow `wf_send` version 3. */
const sendFirstEmail: AlertJob = {
  workflowId: 'wf_send',
  workflowVersionId: 'wfv_send_3',
  steps: [
    requestStep('create_key', 'POST', '/api-keys'),
    requestStep('add_domain', 'POST', '/domains'),
    requestStep('verify_domain', 'POST', '/domains/{id}/verify'),
    requestStep('send_email', 'POST', '/emails'),
  ],
};

const api = (method: string, path: string, status: number) => ({
  method,
  host: 'api.mailer.test',
  path,
  status,
});

function journey(steps: LinkageEvent[]) {
  return { actorName: 'Claude Code', steps };
}

const evaluated = (...outcomes: JourneyOutcome[]) => ({
  kind: 'evaluated',
  outcomes,
});

const finished = (job: AlertJob): JourneyOutcome => ({
  kind: 'job',
  workflowId: job.workflowId,
  workflowVersionId: job.workflowVersionId,
  result: 'finished',
});

const stopped = (
  job: AlertJob,
  stopKey: string,
  answer: string,
): JourneyOutcome => ({
  kind: 'job',
  workflowId: job.workflowId,
  workflowVersionId: job.workflowVersionId,
  result: 'stopped',
  stopKey,
  answer,
});

describe('Matching a journey to jobs', () => {
  // Fails if someone makes the stop rule pick the first never-reached step
  // (verify_domain) over the later step whose every answer failed (D1).
  it('stops at the last reached step whose answers all failed', () => {
    const match = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/domains', 201)),
        step(2, api('POST', '/emails', 422)),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(match).toEqual({
      kind: 'evaluated',
      outcomes: [
        {
          kind: 'job',
          workflowId: 'wf_send',
          workflowVersionId: 'wfv_send_3',
          result: 'stopped',
          stopKey: 'send_email',
          answer: '422',
        },
      ],
    });
  });

  // Fails if someone lets a wildcard alternative (a path of `/*`, a tool of
  // `*`) count as starting the job.
  it('never starts a job on a wildcard alternative', () => {
    const connect: AlertJob = {
      workflowId: 'wf_connect',
      workflowVersionId: 'wfv_connect_1',
      steps: [
        {
          key: 'touch_api',
          title: 'Use the API',
          cites: [FACT],
          alternatives: [
            {
              key: 'touch_api_any',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'GET',
                host: 'api.mailer.test',
                path: '/*',
              },
            },
            {
              key: 'touch_mcp_any',
              surface: 'mcp_server',
              match: { kind: 'mcp_call', server: 'mailer', tool: '*' },
            },
          ],
        },
      ],
    };
    const match = matchJourney(
      journey([step(0, api('GET', '/domains', 200))]),
      [connect],
      [],
    );
    expect(match).toEqual({ kind: 'evaluated', outcomes: [{ kind: 'none' }] });
  });

  // Fails if someone makes a 403 sign-in again: a signed-in agent Mailer
  // refused at "Send the email" would raise no alert, inside the job or
  // outside it (decision 2).
  it('reads a 403 as a refusal, inside a job and outside one', () => {
    const inside = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/emails', 403)),
      ]),
      [sendFirstEmail],
      [],
    );
    const outside = matchJourney(
      journey([step(0, api('GET', '/audiences', 403))]),
      [sendFirstEmail],
      [],
    );
    expect(inside).toEqual(
      evaluated(stopped(sendFirstEmail, 'send_email', '403')),
    );
    expect(outside).toEqual(
      evaluated({
        kind: 'outside',
        surface: 'api',
        stopKey: 'api.mailer.test 403',
        answer: '403',
      }),
    );
  });

  // Fails if someone stops reading a 401 at a job step as sign-in: the
  // journey would be a refusal under the step's own key, and alert (decision 3).
  it('reads a 401 at the last reached step as waiting on sign-in', () => {
    const match = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/emails', 401)),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(match).toEqual(
      evaluated(stopped(sendFirstEmail, 'sign_in:send_email', '401')),
    );
  });

  // Fails if someone names "did not continue" by the first step never
  // reached: a journey that skipped "Add a sending domain" (the domain was
  // there) and verified it would be put at a step it had no need of.
  it('says it did not continue after the last step it completed', () => {
    const match = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/domains/d_91/verify', 200)),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(match).toEqual(
      evaluated(
        stopped(sendFirstEmail, 'after:verify_domain', 'never_reached'),
      ),
    );
  });

  // Fails if someone lets a call several jobs share start each of them: a
  // journey that adds a domain and is refused would be a stop, and an
  // alert, in "Send a first email" as well as "Verify a domain".
  it('counts a shared call in the smallest job, and a finished job always', () => {
    const verifyDomain: AlertJob = {
      workflowId: 'wf_verify',
      workflowVersionId: 'wfv_verify_1',
      steps: [
        requestStep('add_domain', 'POST', '/domains'),
        requestStep('verify_domain', 'POST', '/domains/{id}/verify'),
      ],
    };
    const jobs = [sendFirstEmail, verifyDomain];
    const refused = matchJourney(
      journey([step(0, api('POST', '/domains', 422))]),
      jobs,
      [],
    );
    const sent = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/domains', 201)),
        step(2, api('POST', '/domains/d_91/verify', 200)),
        step(3, api('POST', '/emails', 202)),
      ]),
      jobs,
      [],
    );
    expect(refused).toEqual(
      evaluated(stopped(verifyDomain, 'add_domain', '422')),
    );
    expect(sent).toEqual(
      evaluated(finished(sendFirstEmail), finished(verifyDomain)),
    );
  });

  // Fails if someone compares a page step's query against live traffic:
  // the edge keeps only allowlisted query parameters, so the dashboard's
  // `/emails?tab=sent` arrives as `/emails` and the job would never finish.
  it("reaches a page step whose path has a query on the live page's bare path", () => {
    const openSent: AlertJob = {
      workflowId: 'wf_sent',
      workflowVersionId: 'wfv_sent_1',
      steps: [
        {
          key: 'open_sent',
          title: 'Open the sent emails',
          cites: [FACT],
          alternatives: [
            {
              key: 'open_sent_web',
              surface: 'web_app',
              match: {
                kind: 'browser',
                host: 'mailer.test',
                path: '/emails?tab=sent',
                action: 'Sent',
              },
            },
          ],
        },
      ],
    };
    const page = step(
      0,
      { method: 'GET', host: 'mailer.test', path: '/emails', status: 200 },
      { surface: 'edge' },
    );
    expect(matchJourney(journey([page]), [openSent], [])).toEqual(
      evaluated(finished(openSent)),
    );
  });

  // Fails if someone keys an outside group by the failed path, or takes its
  // surface from where the journey entered: a scanner's 404s on two paths
  // would be two groups and two alerts, filed under docs.
  it("groups outside drops by the failed call's host and answer", () => {
    const docsPage = step(0, api('GET', '/docs/introduction', 200), {
      surface: 'browser',
      clock: 'browser',
    });
    const endedAt = (path: string) =>
      matchJourney(
        journey([docsPage, step(1, api('GET', path, 404))]),
        [sendFirstEmail],
        [],
      );
    const group = evaluated({
      kind: 'outside',
      surface: 'api',
      stopKey: 'api.mailer.test 404',
      answer: '404',
    });
    expect(endedAt('/wp-admin/setup.php')).toEqual(group);
    expect(endedAt('/.env')).toEqual(group);
  });

  // Fails if someone reads a discovery read only by the kind Argus's own
  // recorder sets: a 404 on the OAuth metadata the customer's edge recorded
  // after an MCP 401 would be an outside drop, not sign-in (decision 2).
  it('reads an edge-recorded discovery read as part of a sign-in wall', () => {
    const endedOn = (headerNames: string) =>
      matchJourney(
        journey([
          step(
            0,
            {
              method: 'POST',
              host: 'mcp.mailer.test',
              path: '/mcp',
              status: 401,
            },
            { surface: 'mcp', kind: 'mcp.initialize' },
          ),
          step(
            1,
            {
              method: 'GET',
              host: 'auth.mailer.test',
              path: '/.well-known/oauth-authorization-server',
              status: 404,
            },
            {
              surface: 'edge',
              actor: {
                egress: 'egress-1',
                userAgent: 'claude-cli/2.0.14 (external, cli)',
                client: null,
                transport: { headerNames, acceptEncoding: null },
              },
            },
          ),
        ]),
        [sendFirstEmail],
        [],
      );
    expect(endedOn('host,accept,user-agent')).toEqual(
      evaluated({ kind: 'none' }),
    );
    // Sent with a token, it is a call past sign-in that failed.
    expect(endedOn('host,accept,Authorization,user-agent')).toEqual(
      evaluated({
        kind: 'outside',
        surface: 'api',
        stopKey: 'auth.mailer.test 404',
        answer: '404',
      }),
    );
  });

  // Fails if someone reads a discovery read only as a path that starts at
  // `/.well-known/`: curl's MCP discovery under `/mcp/.well-known/…` after a
  // 401 would read as past sign-in, and its last 404 would alert as an
  // outside group (the Agentrail prod journey of 2026-11-16).
  it('reads a .well-known read under any path as part of a sign-in wall', () => {
    const curl = {
      egress: 'egress-1',
      userAgent: 'curl/8.7.1',
      client: null,
      transport: {
        headerNames: 'host,user-agent,accept',
        acceptEncoding: null,
      },
    };
    const mcp = (index: number, method: string, path: string, status: number) =>
      step(
        index,
        { method, host: 'mcp.agentrail.co', path, status },
        { surface: 'mcp', kind: 'mcp.request', actor: curl },
      );
    const match = matchJourney(
      journey([
        mcp(0, 'POST', '/mcp', 401),
        mcp(1, 'GET', '/mcp/.well-known/openid-configuration', 404),
        mcp(2, 'GET', '/mcp/.well-known/oauth-protected-resource', 404),
        step(
          3,
          {
            method: 'GET',
            host: 'mcp.agentrail.co',
            path: '/.well-known/mcp/server-card.json',
            status: 404,
          },
          { actor: curl },
        ),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(match).toEqual(evaluated({ kind: 'none' }));
  });

  // Fails if default :443 / :80 ports are not stripped when matching workflow
  // hosts or keying outside stops: `jobboard.test:443` would miss `jobboard.test`
  // workflows and split outside stops from `jobboard.test`.
  it('normalizes default :443 and :80 ports while preserving non-default ports', () => {
    const withPort443 = matchJourney(
      journey([
        step(0, {
          method: 'POST',
          host: 'api.mailer.test:443',
          path: '/api-keys',
          status: 201,
        }),
        step(1, {
          method: 'POST',
          host: 'api.mailer.test:443',
          path: '/emails',
          status: 200,
        }),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(withPort443).toEqual(evaluated(finished(sendFirstEmail)));

    const outside443 = matchJourney(
      journey([
        step(0, {
          method: 'GET',
          host: 'example.com:443',
          path: '/.well-known/mcp.json',
          status: 404,
        }),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(outside443).toEqual(
      evaluated({
        kind: 'outside',
        surface: 'api',
        stopKey: 'example.com 404',
        answer: '404',
      }),
    );

    const outside80 = matchJourney(
      journey([
        step(0, {
          method: 'GET',
          host: 'EXAMPLE.COM:80',
          path: '/missing',
          status: 404,
        }),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(outside80).toEqual(
      evaluated({
        kind: 'outside',
        surface: 'api',
        stopKey: 'example.com 404',
        answer: '404',
      }),
    );

    const outsideCustomPort = matchJourney(
      journey([
        step(0, {
          method: 'GET',
          host: 'origin.example.com:10000',
          path: '/missing',
          status: 404,
        }),
      ]),
      [sendFirstEmail],
      [],
    );
    expect(outsideCustomPort).toEqual(
      evaluated({
        kind: 'outside',
        surface: 'api',
        stopKey: 'origin.example.com:10000 404',
        answer: '404',
      }),
    );
  });

  // A successful transport call names no tool. The REST alternative and an
  // observed tool name still identify their respective job.
  it('requires tool evidence for MCP transport fallbacks across surfaces', () => {
    const host = 'api.example.com';
    const toolJob = (tool: string): AlertJob => ({
      workflowId: tool,
      workflowVersionId: tool,
      steps: [
        {
          key: tool,
          title: tool,
          cites: [FACT],
          alternatives: [
            {
              key: 'tool',
              surface: 'mcp_server',
              match: { kind: 'mcp_call', server: 'example', tool },
            },
            {
              key: 'transport',
              surface: 'api',
              match: { kind: 'request', method: '*', host, path: '/v1/mcp/' },
            },
            {
              key: 'rest',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'POST',
                host,
                path: '/' + tool,
              },
            },
          ],
        },
      ],
    });
    const publish = toolJob('publish');
    const archive = toolJob('archive');
    const read = (event: LinkageEvent) =>
      matchJourney(journey([event]), [publish, archive], []);
    const http = {
      method: 'POST',
      host,
      path: '/v1/mcp?session=abc',
      status: 200,
    };
    for (const surface of ['edge', 'browser', 'http'])
      expect(read(step(0, http, { surface }))).toEqual(
        evaluated({ kind: 'none' }),
      );
    expect(read(step(0, { ...http, path: '/publish' }))).toEqual(
      evaluated(finished(publish)),
    );
    expect(
      read(
        step(
          0,
          { ...http, tool: 'archive' },
          {
            surface: 'mcp',
            kind: 'mcp.request',
            content: {
              jsonrpcId: '1',
              isError: false,
              progressToken: null,
              capabilities: null,
            },
          },
        ),
      ),
    ).toEqual(evaluated(finished(archive)));
  });

  // Fails if an edge-captured `POST /mcp` (without tool visibility) matches a
  // workflow step's transport-level `request` fallback alongside a specific
  // `mcp_call` alternative, falsely completing every MCP step in one call.
  it('does not let an edge POST /mcp match specific MCP tool steps', () => {
    const mcpJob: AlertJob = {
      workflowId: '0196a1f2-7c3e-7a10-8b2d-4f5e6a7b8c09',
      workflowVersionId: '0196a1f2-7c3e-7a10-8b2d-4f5e6a7b8c10',
      steps: [
        {
          key: 'list_gigs',
          title: 'List gigs',
          cites: [],
          alternatives: [
            {
              key: 'list_gigs_mcp',
              surface: 'mcp_server',
              match: { kind: 'mcp_call', server: 'mcp', tool: 'list_gigs' },
            },
            {
              key: 'list_gigs_http',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'POST',
                host: 'mcp.test',
                path: '/mcp',
              },
            },
          ],
        },
        {
          key: 'apply_gig',
          title: 'Apply to a gig',
          cites: [],
          alternatives: [
            {
              key: 'apply_gig_mcp',
              surface: 'mcp_server',
              match: { kind: 'mcp_call', server: 'mcp', tool: 'apply_gig' },
            },
            {
              key: 'apply_gig_http',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'POST',
                host: 'mcp.test',
                path: '/mcp',
              },
            },
          ],
        },
      ],
    };
    const edgeMcp = step(
      0,
      { method: 'POST', host: 'mcp.test', path: '/mcp', status: 200 },
      { surface: 'edge' },
    );
    expect(matchJourney(journey([edgeMcp]), [mcpJob], [])).toEqual(
      evaluated({ kind: 'none' }),
    );
  });
});

describe('outside stop breakdown and reasons', () => {
  // Fails if outside 404 probes lose their deterministic explanation or fail to
  // distinguish unpublished discovery files from missing API routes and web pages.
  it('classifies discovery probes, missing API routes, web pages, and error codes', () => {
    expect(
      classifyOutsideRequest(
        'example.com',
        '404',
        'GET /.well-known/mcp/server-card.json',
      ).category,
    ).toBe('discovery_file_missing');
    expect(
      classifyOutsideRequest('api.example.com', '404', 'GET /v1/inbox/:id')
        .category,
    ).toBe('missing_api_endpoint');
    expect(
      classifyOutsideRequest('www.example.com', '404', 'GET /blog/post')
        .category,
    ).toBe('missing_web_page');
    expect(
      classifyOutsideRequest('app.example.com', '409', 'POST /security')
        .category,
    ).toBe('state_conflict');

    const breakdown = buildOutsideBreakdown('mcp.test', '404', [
      'GET /.well-known/mcp.json',
      'GET /.well-known/mcp.json',
      'GET /llms.txt',
      null,
    ]);
    expect(breakdown.primaryCategory).toBe('discovery_file_missing');
    expect(breakdown.summary).toContain('discovery files');
    expect(breakdown.sampledJourneys).toBe(4);
    expect(breakdown.topRequests).toMatchObject([
      {
        request: 'GET /.well-known/mcp.json',
        count: 2,
        category: 'discovery_file_missing',
        explanation: expect.stringContaining('discovery') as string,
      },
      {
        request: 'GET /llms.txt',
        count: 1,
        category: 'discovery_file_missing',
        explanation: expect.stringContaining(
          'machine-readable site instructions',
        ) as string,
      },
    ]);
  });
});

describe('A tool call whose answer was not read', () => {
  /** "Send a first email" over Mailer's MCP server: a key, then the tool. */
  const sendOverMcp: AlertJob = {
    workflowId: 'wf_send_mcp',
    workflowVersionId: 'wfv_send_mcp_1',
    steps: [
      requestStep('create_key', 'POST', '/api-keys'),
      {
        key: 'send_email',
        title: 'send_email',
        cites: [FACT],
        alternatives: [
          {
            key: 'send_email_mcp',
            surface: 'mcp_server',
            match: { kind: 'mcp_call', server: 'mailer', tool: 'send-email' },
          },
        ],
      },
    ],
  };
  /** A `tools/call` answered 200; `isError` null where it was not read. */
  const toolCall = (index: number, isError: boolean | null) =>
    step(
      index,
      { method: 'POST', host: 'mcp.mailer.test', path: '/mcp', status: 200 },
      {
        surface: 'mcp',
        kind: 'mcp.request',
        http: {
          method: 'POST',
          host: 'mcp.mailer.test',
          path: '/mcp',
          status: 200,
          location: null,
          contentType: 'application/json',
          linksOut: [],
          requestBytes: null,
          responseBytes: null,
          tool: 'send-email',
        },
        content: {
          jsonrpcId: String(index),
          isError,
          progressToken: null,
          capabilities: null,
        },
      },
    );
  const sent = (isError: boolean | null) =>
    matchJourney(
      journey([step(0, api('POST', '/api-keys', 201)), toolCall(1, isError)]),
      [sendOverMcp],
      [],
    );

  // Fails if someone counts an answer nobody read as a success: the job
  // would be stored finished with no evidence the product accepted the call.
  // Fails too if someone counts it as a failure, raising a stop and an alert.
  it('counts the job neither finished nor stopped', () => {
    expect(sent(null)).toEqual(evaluated({ kind: 'none' }));
    expect(sent(false)).toEqual(evaluated(finished(sendOverMcp)));
    expect(sent(true)).toEqual(
      evaluated(stopped(sendOverMcp, 'send_email', 'mcp_tool_error')),
    );
  });
});

describe('Production tracking deciding a journey', () => {
  /** The workflow's production attempt, started by the journey's first call. */
  const attempt = (state: 'pending' | 'failed' | 'unknown') => [
    { workflowId: 'wf_send', startEventId: 'event-0', state },
  ];

  // Fails if someone reads a journey whose attempt is still pending: its
  // outcome would be stored before production tracking decides, and never
  // read again (decision 4).
  it('reads a journey again later while its attempt is pending', () => {
    const match = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/emails', 202)),
      ]),
      [sendFirstEmail],
      attempt('pending'),
    );
    expect(match).toEqual({ kind: 'evaluate_later' });
  });

  // Fails if someone stores a quiet attempt the rules found no stop for as
  // `never_reached`: Mailer's alert would say the agent "made no further
  // request" when production tracking only saw the attempt go quiet.
  it('puts a quiet attempt after the last step, answered unknown', () => {
    const match = matchJourney(
      journey([step(0, api('POST', '/emails', 202))]),
      [sendFirstEmail],
      attempt('unknown'),
    );
    expect(match).toEqual(
      evaluated(stopped(sendFirstEmail, 'after:send_email', 'unknown')),
    );
  });

  // Fails if someone lets the rules' "finished" stand over a failed
  // attempt: a journey whose email call returned 202 but whose attempt
  // production tracking saw fail would count as finished, and raise no
  // alert.
  it('refuses a failed attempt the rules read as finished at the last step', () => {
    const match = matchJourney(
      journey([
        step(0, api('POST', '/api-keys', 201)),
        step(1, api('POST', '/domains', 201)),
        step(2, api('POST', '/domains/d_91/verify', 200)),
        step(3, api('POST', '/emails', 202)),
      ]),
      [sendFirstEmail],
      attempt('failed'),
    );
    expect(match).toEqual(
      evaluated(stopped(sendFirstEmail, 'send_email', 'failed')),
    );
  });
  // Fails if someone lets a version with no steps into the alert jobs: a
  // failed attempt of it has no step to stop at, the matcher throws, and the
  // workspace's pass fails on every journey. Synthetic: Mailer's job written
  // from the job alone (workflows LLD D9), beside its send-an-email job.
  it('leaves a job whose version has no steps out of the jobs a journey is read against', () => {
    const jobs = alertJobsOf([
      {
        workflowId: 'wf_send',
        workflowVersionId: 'wfv_send_3',
        content: {
          schemaVersion: 2,
          job: {
            text: 'Send a transactional email from an app',
            outcome: 'Mailer accepted the email for delivery',
          },
          writtenFrom: { kind: 'job' },
          steps: [],
          results: [
            {
              key: 'r1',
              title: 'The email was accepted',
              confirms: null,
              signals: [
                {
                  kind: 'judge',
                  key: 'r1a',
                  templateId: 'job_done',
                  slot: 'outcome',
                },
              ],
            },
          ],
          claimKeys: [],
          seed: [],
        },
      },
    ]);
    expect(jobs).toEqual([]);
    expect(
      matchJourney(
        journey([step(0, api('POST', '/emails', 202))]),
        jobs,
        attempt('failed'),
      ).kind,
    ).toBe('evaluated');
  });
});

describe('Jobs that share steps', () => {
  const site = (path: string, status = 200) => ({
    method: 'GET',
    host: 'api.example.com',
    path,
    status,
  });
  const get = (key: string, path: string) =>
    requestStep(key, 'GET', path, 'api.example.com');
  const job = (id: string, steps: WorkflowStep[]): AlertJob => ({
    workflowId: `wf_${id}`,
    workflowVersionId: `wfv_${id}_1`,
    steps,
  });

  const jobA = job('a', [get('start_a', '/startA'), get('done', '/done')]);
  const jobB = job('b', [get('start_b', '/startB'), get('done', '/done')]);

  // Fails if someone lets a single call to a terminal step several
  // multi-step jobs share finish each of them: one `GET /done` would count
  // as finishing both jobs though the journey never began either.
  it('finishes no multi-step job on a single call to the terminal step they share', () => {
    expect(
      matchJourney(journey([step(0, site('/done'))]), [jobA, jobB], []),
    ).toEqual(evaluated({ kind: 'none' }));
  });

  // Fails if someone lets the shared `/done` finish every job ending there:
  // a journey that walked `/startA` then `/done` would finish B as well,
  // whose start it never called.
  it('finishes only the job whose earlier step the journey walked', () => {
    expect(
      matchJourney(
        journey([step(0, site('/startA')), step(1, site('/done'))]),
        [jobA, jobB],
        [],
      ),
    ).toEqual(evaluated(finished(jobA)));
  });

  // Fails if someone gates every multi-step job finished on its last step
  // alone: a terminal step only one job has, or a one-step job, still
  // finishes on that single call.
  it('still finishes on an unshared terminal step or a one-step job', () => {
    const jobC = job('c', [get('start_c', '/startC'), get('done_c', '/doneA')]);
    const ping = job('ping', [get('done', '/done')]);
    expect(
      matchJourney(journey([step(0, site('/doneA'))]), [jobA, jobB, jobC], []),
    ).toEqual(evaluated(finished(jobC)));
    expect(
      matchJourney(journey([step(0, site('/done'))]), [jobA, jobB, ping], []),
    ).toEqual(evaluated(finished(ping)));
  });

  // Fails if someone allows the same terminal event to satisfy an overlapping
  // earlier template step (e.g. `/items/{id}` matching `/items/done`) as
  // proof that the journey reached the job apart from its shared last step.
  it('requires distinct non-terminal evidence when an earlier template overlaps the shared last step', () => {
    const overlapA = job('overlap_a', [
      get('item', '/items/{id}'),
      get('done', '/items/done'),
    ]);
    const overlapB = job('overlap_b', [
      get('item', '/items/{slug}'),
      get('done', '/items/done'),
    ]);
    expect(
      matchJourney(
        journey([step(0, site('/items/done'))]),
        [overlapA, overlapB],
        [],
      ),
    ).toEqual(evaluated({ kind: 'none' }));
    expect(
      matchJourney(
        journey([step(0, site('/items/42')), step(1, site('/items/done'))]),
        [overlapA, overlapB],
        [],
      ),
    ).toEqual(evaluated(finished(overlapA), finished(overlapB)));
  });

  // Fails if someone counts every job when the calls split across jobs no
  // one job covers ([[A,B],[C,D]]): four guessed outcomes where the journey
  // fits none of the jobs plainly (D3).
  it('counts a journey whose calls no single job covers in no job', () => {
    const shared = (id: string, first: string, second: string) =>
      job(id, [get('first', first), get(`second_${id}`, second)]);
    const jobs = [
      shared('one', '/x', '/one'),
      shared('two', '/x', '/two'),
      shared('three', '/y', '/three'),
      shared('four', '/y', '/four'),
    ];
    expect(
      matchJourney(
        journey([step(0, site('/x')), step(1, site('/y'))]),
        jobs,
        [],
      ),
    ).toEqual(evaluated({ kind: 'none' }));
  });
});

describe('A probe-named journey with a production attempt', () => {
  const probeJob: AlertJob = {
    workflowId: 'wf_probe_send',
    workflowVersionId: 'wfv_probe_send_1',
    steps: [
      requestStep('create_key', 'POST', '/api-keys', 'api.example.com'),
      requestStep('send', 'POST', '/emails', 'api.example.com'),
    ],
  };
  const probeJourney = (steps: LinkageEvent[]) => ({
    actorName: 'probe',
    steps,
  });
  const sent = [
    step(0, {
      method: 'POST',
      host: 'api.example.com',
      path: '/api-keys',
      status: 201,
    }),
    step(1, {
      method: 'POST',
      host: 'api.example.com',
      path: '/emails',
      status: 202,
    }),
  ];
  const attempt = (state: 'pending' | 'completed') => [
    { workflowId: 'wf_probe_send', startEventId: 'event-0', state },
  ];

  // Fails if someone checks the actor name before the attempts: a journey
  // production tracking saw complete would be filed as a probe.
  it('reads the tracked job, not a probe, once its attempt completed', () => {
    expect(
      matchJourney(probeJourney(sent), [probeJob], attempt('completed')),
    ).toEqual(evaluated(finished(probeJob)));
  });

  // Fails if someone files a probe-named journey with a pending attempt as
  // a probe: it would never be read again once tracking decides.
  it('reads it again later while its attempt is pending', () => {
    expect(
      matchJourney(probeJourney(sent), [probeJob], attempt('pending')),
    ).toEqual({ kind: 'evaluate_later' });
  });

  // Fails if someone drops the probe rule: a scanner's walk would count in
  // the job.
  it('is a probe when no attempt is tracked', () => {
    expect(matchJourney(probeJourney(sent), [probeJob], [])).toEqual(
      evaluated({ kind: 'probe' }),
    );
  });
});
