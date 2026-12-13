import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  feedbackReportJsonSchema,
  type FeedbackProject,
} from '@agentrail/contracts';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  feedbackKits,
  feedbackToolInputSchema,
  PLACEMENTS,
  SECRET_VARIABLE,
  testReportPrompt,
} from './kits';

const project: FeedbackProject = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'acme',
  name: 'Acme',
  invitation: null,
  status: 'accepting',
  slugFixed: false,
  surfaces: [],
  signedOnly: false,
  suspended: false,
  limits: { perHour: 600, perDay: 5_000 },
  refusals: { last7Days: 0, latestHour: null },
  pageUrl: 'https://feedback.test/p/acme',
  cardUrl: 'https://feedback.test/v1/feedback/acme',
  collectionUrl: 'https://feedback.test/v1/feedback/acme/reports',
  createdAt: '2026-10-01T10:00:00.000Z',
};

const kits = feedbackKits(project);
const textOf = (kit: (typeof kits)[number]) =>
  [kit.prompt ?? '', ...kit.snippets.map((snippet) => snippet.code)].join('\n');
/** The invitations themselves, as opposed to code that sends a report. */
const invitations = (projectKits: typeof kits) =>
  projectKits.flatMap((kit) =>
    kit.snippets.filter(
      (snippet) =>
        snippet.moments.length > 0 &&
        snippet.language !== 'typescript' &&
        snippet.language !== 'python',
    ),
  );

/** Syntax errors TypeScript finds in a generated snippet. */
function syntaxErrors(code: string) {
  return (
    ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext },
    }).diagnostics ?? []
  ).map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
  );
}

type ForwardFeedback = (
  report: Record<string, unknown>,
  requestId: string,
  options?: { test?: boolean },
) => Promise<string>;

/** The API kit's forwarder, compiled and loaded as a customer would run it. */
async function loadForwarder(): Promise<ForwardFeedback> {
  const [, api] = kits;
  const forwarder = api?.snippets.find(
    (snippet) => snippet.language === 'typescript',
  );
  const javascript = ts.transpileModule(forwarder?.code ?? '', {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const file = join(mkdtempSync(join(tmpdir(), 'kit-')), 'forward.mjs');
  writeFileSync(file, javascript);
  const { forwardFeedback } = (await import(
    /* @vite-ignore */ pathToFileURL(file).href
  )) as { forwardFeedback: ForwardFeedback };
  return forwardFeedback;
}

/**
 * The MCP TypeScript kit, compiled and run as a customer's server would: its
 * zod import points at this app's zod, and its `server` is a stub that keeps
 * what was registered.
 */
async function loadMcpKit() {
  const [, , mcp] = kits;
  const handler = mcp?.snippets.find(
    (snippet) => snippet.language === 'typescript',
  );
  const zod = pathToFileURL(createRequire(import.meta.url).resolve('zod')).href;
  const javascript = ts
    .transpileModule(handler?.code ?? '', {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    .outputText.replace("from 'zod'", `from '${zod}'`);
  const tools: string[] = [];
  vi.stubGlobal('server', {
    registerTool: (name: string) => tools.push(name),
  });
  const file = join(mkdtempSync(join(tmpdir(), 'kit-')), 'mcp.mjs');
  writeFileSync(file, javascript);
  const { sendTestReport } = (await import(
    /* @vite-ignore */ pathToFileURL(file).href
  )) as { sendTestReport: () => Promise<string> };
  return { sendTestReport, tools };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('feedback integration kits', () => {
  it("fills every kit with the project's own addresses, and every page link with its placement", () => {
    for (const kit of kits) {
      // A URL at the end of a sentence leaves its full stop outside.
      const urls = (textOf(kit).match(/https?:\/\/[^\s"'`)<>]+/gu) ?? []).map(
        (url) => url.replace(/[.,;:]+$/u, ''),
      );
      expect(urls.length, kit.surface).toBeGreaterThan(0);
      // The one other URL is the tool schema's own `$schema`.
      for (const url of urls.filter(
        (one) => !one.startsWith('https://json-schema.org/'),
      )) {
        expect(url.startsWith('https://feedback.test/'), url).toBe(true);
        if (url.startsWith(project.pageUrl)) {
          const placement = new URL(url).searchParams.get('invite');
          expect(Object.values(PLACEMENTS), url).toContain(placement);
        }
      }
    }
  });

  it('carries a chosen placement label for its moment only', () => {
    const [website] = feedbackKits(project, { docs: 'footer' });
    const docs = website?.snippets.find((snippet) =>
      snippet.moments.includes('docs'),
    );
    const deadEnd = website?.snippets.find((snippet) =>
      snippet.moments.includes('deadEnd'),
    );
    expect(docs?.code).toContain('?invite=footer');
    expect(website?.prompt).toContain('?invite=footer');
    expect(deadEnd?.code).toContain(`?invite=${PLACEMENTS.deadEnd}`);
  });

  it("gives the MCP tool the report contract's schema, less what its handler sets", () => {
    const contract = feedbackReportJsonSchema() as {
      properties: Record<string, unknown>;
    };
    const tool = feedbackToolInputSchema() as {
      properties: Record<string, unknown>;
      required: string[];
    };
    for (const setByHandler of [
      'surface',
      'requestReference',
      'metadata',
      'productVersion',
    ]) {
      expect(Object.keys(contract.properties)).toContain(setByHandler);
      expect(Object.keys(tool.properties)).not.toContain(setByHandler);
    }
    expect(tool.properties).toHaveProperty('invite');
    expect(tool.required).toEqual(['observation']);
  });

  it('says every invitation is optional, one report per task, without credentials or private conversations', () => {
    const lines = invitations(kits);
    expect(lines.length).toBeGreaterThan(5);
    for (const { code } of lines) {
      expect(code.toLowerCase(), code).toContain('optional');
      expect(code, code).toContain('per task');
      expect(code, code).toMatch(/credentials or private conversations/u);
    }
  });

  it.each([
    "Joe's Tools",
    'The "Best" API',
    'Line\nBreak </p><script>alert(1)</script>',
    'Back`tick ${process.exit(1)} */ //',
  ])('writes code that still parses for a product named %j', (name) => {
    const hostile = feedbackKits({ ...project, name });
    for (const snippet of hostile.flatMap((kit) => kit.snippets)) {
      if (snippet.language === 'typescript') {
        expect(syntaxErrors(snippet.code), snippet.title).toEqual([]);
      }
      if (snippet.language === 'json') {
        expect(
          () => JSON.parse(snippet.code) as unknown,
          snippet.title,
        ).not.toThrow();
      }
      if (snippet.language === 'html') {
        expect(snippet.code, snippet.title).not.toContain('<script>');
      }
    }
  });

  it("forwards only an agent's own fields, signed so the API's check passes, and never throws on a refusal", async () => {
    const forwardFeedback = await loadForwarder();
    const secret = `fbsec_${'k'.repeat(43)}`;
    vi.stubEnv(SECRET_VARIABLE, secret);
    const sent: { headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      sent.push({
        headers: init.headers as Record<string, string>,
        body: init.body as string,
      });
      return Promise.resolve(new Response('{}', { status: 201 }));
    });

    const answer = await forwardFeedback(
      {
        observation: 'The export endpoint returned 500 twice.',
        surface: 'web',
        metadata: { plan: 'enterprise' },
      },
      'req_123',
    );
    expect(answer).toContain('received your feedback');
    const [request] = sent;
    const timestamp = request?.headers['feedback-timestamp'] ?? '';
    expect(request?.headers['feedback-signature']).toBe(
      createHmac('sha256', secret)
        .update(`${timestamp}.${request?.body ?? ''}`)
        .digest('hex'),
    );
    expect(JSON.parse(request?.body ?? '{}')).toEqual({
      invite: PLACEMENTS.apiDocs,
      observation: 'The export endpoint returned 500 twice.',
      surface: 'api',
      requestReference: 'req_123',
    });

    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response('<html>Bad gateway</html>', { status: 503 }),
      ),
    );
    expect(
      await forwardFeedback({ observation: 'It broke again today.' }, 'r'),
    ).toBe('Feedback was not recorded: Agentrail answered 503');
  });

  it('tells the agent why a report was not recorded, and logs it on the customer side without the report or the secret', async () => {
    const forwardFeedback = await loadForwarder();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const observation = 'The export endpoint returned 500 twice.';
    const failures: [string, () => Promise<Response>][] = [
      [
        'Feedback was not recorded: This feedback project is paused and is not accepting reports right now.',
        () =>
          Promise.resolve(
            Response.json(
              {
                message:
                  'This feedback project is paused and is not accepting reports right now.',
              },
              { status: 403 },
            ),
          ),
      ],
      [
        'Feedback was not recorded: Agentrail could not be reached.',
        () => Promise.reject(new TypeError('fetch failed')),
      ],
      [
        'Feedback was not recorded: Agentrail did not answer in time.',
        () =>
          Promise.reject(
            new DOMException('The operation timed out.', 'TimeoutError'),
          ),
      ],
    ];
    const secret = `fbsec_${'k'.repeat(43)}`;
    vi.stubEnv(SECRET_VARIABLE, secret);
    for (const [answer, fetchStub] of failures) {
      vi.stubGlobal('fetch', fetchStub);
      expect(await forwardFeedback({ observation }, 'r')).toBe(answer);
    }
    vi.stubEnv(SECRET_VARIABLE, '');
    expect(await forwardFeedback({ observation }, 'r')).toBe(
      'Feedback was not recorded: it is not set up here.',
    );

    expect(warn).toHaveBeenCalledTimes(failures.length + 1);
    const logged = warn.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('paused');
    expect(logged).toContain('fetch failed');
    expect(logged).toContain('TimeoutError');
    expect(logged).toContain(`${SECRET_VARIABLE} is not set`);
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(observation);
  });

  it("names each moment's own label, renamed or signed only", () => {
    const [, api] = feedbackKits(
      { ...project, signedOnly: true },
      { apiDocs: 'reference_docs' },
    );
    const lines = api?.snippets.map((snippet) => snippet.code).join('\n') ?? '';
    expect(lines).toContain(`invite \\"${PLACEMENTS.apiError}\\"`);
    expect(lines).toContain(`invite \\"${PLACEMENTS.apiMissing}\\"`);
    // The forwarder's default is the renamed label, not the built-in one.
    expect(lines).toContain('invite: "reference_docs"');
  });

  it('never sends agents to the page or the unsigned endpoint of a signed-only project', () => {
    const signed = feedbackKits({ ...project, signedOnly: true });
    const [website, api, , cli] = signed;
    for (const kit of [website, cli]) {
      expect(kit?.snippets, kit?.surface).toEqual([]);
      expect(kit?.note, kit?.surface).toBeTruthy();
    }
    for (const snippet of invitations(signed)) {
      expect(snippet.code, snippet.title).not.toContain(project.pageUrl);
      expect(snippet.code, snippet.title).not.toContain(project.collectionUrl);
    }
    expect(api?.prompt).toContain('Required');
    // Its test goes through the signed kit: the prompt names no unsigned
    // address to post to.
    expect(testReportPrompt({ ...project, signedOnly: true })).not.toContain(
      project.collectionUrl,
    );
  });

  it('marks a report the forwarder sends as a test only when asked', async () => {
    const forwardFeedback = await loadForwarder();
    vi.stubEnv(SECRET_VARIABLE, `fbsec_${'k'.repeat(43)}`);
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return Promise.resolve(new Response('{}', { status: 201 }));
    });

    await forwardFeedback({ observation: 'Checking the setup works.' }, 'r', {
      test: true,
    });
    await forwardFeedback(
      { observation: 'It broke again today.', test: true },
      'r',
    );
    expect(bodies).toEqual([
      expect.objectContaining({ test: true }),
      expect.not.objectContaining({ test: true }),
    ]);
  });
  it("sends the MCP kit's test report signed and marked as a test, through a function no agent sees", async () => {
    const { sendTestReport, tools } = await loadMcpKit();
    const secret = `fbsec_${'k'.repeat(43)}`;
    vi.stubEnv(SECRET_VARIABLE, secret);
    const sent: { headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      sent.push({
        headers: init.headers as Record<string, string>,
        body: init.body as string,
      });
      return Promise.resolve(new Response('{}', { status: 201 }));
    });

    expect(await sendTestReport()).toContain('received your feedback');
    // The test function is not a tool: the server lists only the report tool.
    expect(tools).toEqual(['submit_product_feedback']);
    const [request] = sent;
    const timestamp = request?.headers['feedback-timestamp'] ?? '';
    expect(request?.headers['feedback-signature']).toBe(
      createHmac('sha256', secret)
        .update(`${timestamp}.${request?.body ?? ''}`)
        .digest('hex'),
    );
    expect(JSON.parse(request?.body ?? '{}')).toMatchObject({
      surface: 'mcp',
      invite: PLACEMENTS.tool,
      test: true,
    });
    // The prompt that runs it names the function the kit exports.
    expect(testReportPrompt(project)).toContain('sendTestReport()');
  });
});
