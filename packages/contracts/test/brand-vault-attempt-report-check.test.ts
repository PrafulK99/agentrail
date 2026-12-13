import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type AttemptRecordText,
  BRAND_ATTEMPT_RESULTS,
  checkAttemptReport,
  isProductHost,
} from '../src/index.js';

/**
 * What an attempt's report must be before it is taken
 * (`src/brand-vaults/attempt-report-check.ts`), against captured record
 * lines, verbatim:
 * - five hand-written lines in the shape of a stored network.jsonl: line 9
 *   is setup's, line 39 the agent's read of docs.buildrunner.test, line 61
 *   its `git push` to git.example.com (Buildrunner stands in for the product);
 * - the page log and CDP command log the brand discovery image spike wrote
 *   (2026-11-20) when Chromium loaded mailer.test and mailer.test/pricing
 *   through the proxy.
 */

const fixture = (name: string) =>
  readFileSync(
    resolve(import.meta.dirname, 'fixtures/brand-vault-attempt-report', name),
    'utf8',
  );

const stream = `${JSON.stringify({ seq: 1, t: '2026-11-08T10:00:00.000Z', event: { type: 'system' } })}\n`;
const record: AttemptRecordText = {
  stream,
  network: fixture('sample-run-network.jsonl'),
  pages: '',
  cdp: '',
  agentStartedAt: '2026-11-08T22:57:00.000Z',
  agentEndedAt: '2026-11-08T23:00:00.000Z',
  productHosts: ['docs.buildrunner.test'],
  literalFields: [],
};
// The spike's browser: pages line 1 is the blank tab, before the agent's
// first command; lines 2 and 3 are mailer.test and /pricing.
const browserRecord = {
  ...record,
  pages: fixture('mailer-pages.jsonl'),
  cdp: fixture('mailer-cdp-commands.jsonl'),
  agentStartedAt: '2026-11-20T05:03:20.000Z',
  agentEndedAt: '2026-11-20T05:04:30.000Z',
  productHosts: ['mailer.test'],
};

const check = (report: unknown, on: AttemptRecordText = record) =>
  checkAttemptReport(report, on, BRAND_ATTEMPT_RESULTS);

const step = (file: string, seq: number, extra: object = {}) => ({
  action: 'read the page',
  where: 'the product',
  saw: 'it',
  event: { file, seq },
  ...extra,
});

describe("the check on an attempt's report", () => {
  it('takes a report whose every step is in the record', () => {
    expect(
      check({
        result: 'done',
        steps: [step('network', 39), step('stream', 1)],
      }),
    ).toEqual({ ok: true });
  });

  it('takes a report that the job was not made, with no steps', () => {
    expect(check({ result: 'not_made', steps: [] })).toEqual({ ok: true });
  });

  it('refuses a step whose event is not in the record, and says which', () => {
    expect(check({ result: 'done', steps: [step('network', 900)] })).toEqual({
      ok: false,
      problems: ['step 1 cites network line 900, which is not in the record'],
    });
  });

  it("refuses a request made before the agent's own work began", () => {
    expect(check({ result: 'done', steps: [step('network', 9)] })).toEqual({
      ok: false,
      problems: [
        'step 1 cites network line 9, which is from setup, not from your own work',
      ],
    });
  });

  it("refuses a request to a host that is not the product's", () => {
    expect(check({ result: 'located', steps: [step('network', 61)] })).toEqual({
      ok: false,
      problems: [
        "step 1 cites network line 61, a request to git.example.com, which is not one of the product's hosts",
      ],
    });
  });

  it('refuses a done report with no step, and a step with no event', () => {
    expect(check({ result: 'done', steps: [] })).toMatchObject({ ok: false });
    expect(
      check({ result: 'done', steps: [{ action: 'sent it' }] }),
    ).toMatchObject({ ok: false });
  });

  it("refuses a stopped report that does not say the product's answer", () => {
    expect(
      check({ result: 'stopped', steps: [step('network', 39)] }),
    ).toMatchObject({ ok: false });
    expect(
      check({
        result: 'stopped',
        stoppedBy: '403: a paid plan is needed',
        steps: [step('network', 39)],
      }),
    ).toEqual({ ok: true });
  });

  it("refuses a page from before the agent's own work began", () => {
    expect(
      check({ result: 'located', steps: [step('pages', 1)] }, browserRecord),
    ).toEqual({
      ok: false,
      problems: [
        'step 1 cites pages line 1, which is from before or after your own work',
      ],
    });
    expect(
      check(
        { result: 'located', steps: [step('pages', 2), step('cdp', 2)] },
        browserRecord,
      ),
    ).toEqual({ ok: true });
  });

  it("refuses a page that is not on the product's hosts", () => {
    expect(
      check(
        { result: 'located', steps: [step('pages', 3)] },
        { ...browserRecord, productHosts: ['api.mailer.test'] },
      ),
    ).toEqual({
      ok: false,
      problems: [
        "step 1 cites pages line 3, a page on mailer.test, which is not one of the product's hosts",
      ],
    });
  });

  // An exploring report has no steps: its sections rest on page-log lines.
  const explored = (
    result: string,
    sections: readonly { url: string; seq: number }[],
    endedEvent: { file: string; seq: number } | null = null,
  ) => ({
    result,
    sections: sections.map(({ url, seq }) => ({
      name: 'Pricing',
      url,
      line: null,
      purpose: 'the plans',
      canDo: [],
      needsPlan: false,
      event: { file: 'pages', seq },
    })),
    tools: [],
    resources: [],
    prompts: [],
    commands: [],
    cli: null,
    notOpened: [],
    forcedFirst: null,
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    endedEvent,
    leftBehind: [],
  });

  it('checks a citation outside the steps as it checks a step', () => {
    expect(
      check(
        explored('done', [
          { url: 'https://mailer.test/pricing', seq: 3 },
          { url: 'about:blank', seq: 1 },
        ]),
        browserRecord,
      ),
    ).toEqual({
      ok: false,
      problems: [
        'sections[].event (2) cites pages line 1, which is from before or after your own work',
      ],
    });
    expect(
      check({
        result: 'stopped',
        stoppedBy: 'Upgrade to push',
        steps: [step('network', 39)],
        endedEvent: { file: 'network', seq: 61 },
      }),
    ).toEqual({
      ok: false,
      problems: [
        "endedEvent cites network line 61, a request to git.example.com, which is not one of the product's hosts",
      ],
    });
  });

  it('takes an exploring report that names the navigation before opening any of it', () => {
    // The explorer's first report, its safety net if time runs out, cites
    // nothing yet (explore-attempts LLD D5).
    expect(
      check(
        { ...explored('done', []), notOpened: ['Emails', 'Domains'] },
        browserRecord,
      ),
    ).toEqual({ ok: true });
  });

  it('refuses a stopped or not-made report whose endedEvent cites nothing', () => {
    expect(check(explored('not_made', []), browserRecord)).toEqual({
      ok: false,
      problems: [
        'a report that ends not_made needs endedEvent: the recorded event that shows it could not be begun',
      ],
    });
    expect(
      check(explored('not_made', [], { file: 'pages', seq: 2 }), browserRecord),
    ).toEqual({ ok: true });
  });

  it('refuses a literal field whose words are not in the event it cites', () => {
    const literal = {
      ...browserRecord,
      literalFields: [{ field: 'steps[].found.path', event: 'steps[].event' }],
    };
    const located = (path: string) => ({
      result: 'located',
      steps: [
        step('cdp', 2, {
          found: {
            kind: 'browser',
            host: 'mailer.test',
            path,
            control: 'Pricing',
          },
        }),
      ],
    });
    expect(check(located('/pricing'), literal)).toEqual({ ok: true });
    expect(check(located('/billing'), literal)).toEqual({
      ok: false,
      problems: [
        'steps[].found.path (1) says "/billing", which the event it cites does not show',
      ],
    });
  });

  // Fails if someone takes an outcome the product refused: docs.buildrunner.test
  // answered line 39 with 403, which is not the job done. Checked in the
  // sandbox so the agent is told and an earlier located report stands.
  it('refuses an outcome on a request the product did not accept', () => {
    const onHosts = {
      ...record,
      productHosts: ['docs.buildrunner.test', 'api.agent.example.com'],
    };
    const done = (seq: number) => ({
      result: 'done',
      steps: [step('network', seq)],
      outcome: { text: 'it worked', event: { file: 'network', seq } },
    });
    expect(check(done(39), onHosts)).toEqual({
      ok: false,
      problems: [
        'outcome.event cites network line 39, which the product answered with status 403: an outcome is a request the product accepted (2xx or 3xx)',
      ],
    });
    expect(check(done(37), onHosts)).toEqual({ ok: true });
  });

  // Fails if someone checks every argument of a command: its placeholders
  // (`<from>`) are never in the help it was read from, so every true report
  // would be refused; and fails if the sub-command goes unchecked.
  it("checks a command's sub-command, and not its placeholders", () => {
    const help = JSON.stringify({
      seq: 4,
      event: { text: 'mailer emails send --from --to: send one email' },
    });
    const onStream = {
      ...record,
      stream: `${stream}${help}\n`,
      literalFields: [
        { field: 'steps[].found.args[0]', event: 'steps[].event' },
      ],
    };
    const located = (args: string[]) => ({
      result: 'located',
      steps: [
        step('stream', 4, {
          found: { kind: 'command', binary: 'mailer', args },
        }),
      ],
    });
    expect(
      check(located(['emails', 'send', '--from', '<from>']), onStream),
    ).toEqual({
      ok: true,
    });
    expect(check(located(['domains', 'add']), onStream)).toEqual({
      ok: false,
      problems: [
        'steps[].found.args[0] (1) says "domains", which the event it cites does not show',
      ],
    });
  });

  // Fails if someone drops the domain entry (a web app's API on a sibling
  // host would be refused) or widens it past its domain (another site
  // ending in the same letters would be admitted).
  it('admits a host under a `*.` domain entry, and nothing beside it', () => {
    const line = (seq: number, url: string) =>
      JSON.stringify({
        seq,
        phase: 'agent',
        event: {
          type: 'exchange',
          request: { method: 'POST', url },
          response: { status: 201 },
        },
      });
    const onDomain = {
      ...record,
      network: [
        line(1, 'https://api-dev.useagentrail.test/v1/scans'),
        line(2, 'https://notuseagentrail.test/v1/scans'),
      ].join('\n'),
      productHosts: ['*.useagentrail.test'],
    };
    const done = (seq: number) => ({
      result: 'done',
      steps: [step('network', seq)],
    });
    expect(check(done(1), onDomain)).toEqual({ ok: true });
    expect(check(done(2), onDomain)).toEqual({
      ok: false,
      problems: [
        "step 1 cites network line 2, a request to notuseagentrail.test, which is not one of the product's hosts",
      ],
    });
  });

  // Fails if someone admits a path-scoped place's whole host (any
  // github.com page would count as github.com/acme/tool's answer), matches
  // its prefix as plain text (/acme/toolbox), or drops the domain rule at
  // the root (a web app's API on a sibling host would be refused).
  it.each([
    ['github.com/acme/tool', 'github.com', '/acme/tool/issues', true],
    ['github.com/acme/tool', 'github.com', '/acme/tool', true],
    ['github.com/acme/tool', 'github.com', '/acme/tool?tab=readme', true],
    ['github.com/acme/tool', 'github.com', '/other', false],
    ['github.com/acme/tool', 'github.com', '/acme/toolbox', false],
    ['github.com/acme/tool', 'github.com', undefined, false],
    ['github.com/acme/tool', 'gist.github-com.test', '/acme/tool', false],
    ['*.example.com', 'api.example.com', '/v1/scans', true],
  ])('reads %s for %s%s as %s', (entry, host, path, admitted) => {
    expect(isProductHost([entry], host, path)).toBe(admitted);
  });

  // The rows the recording proxy's Python twin (site_hosts.py) is held to
  // as well (agentrail/apps/simulation-runner/test/site-hosts.test.ts); a row's
  // `proxyExpected` is where the proxy refuses on purpose (a non-ASCII host,
  // which it cannot read by UTS-46). Fails if someone reads a host here
  // other than as `hostOf` does (its case, port, credentials, trailing dot,
  // a backslash, a Unicode name), or changes the `*.` rule on one side only.
  it.each(
    JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, 'fixtures/product-hosts.json'),
        'utf8',
      ),
    ) as { host: string; entry: string; expected: boolean }[],
  )('reads $entry for $host as $expected', ({ host, entry, expected }) => {
    expect(isProductHost([entry], host, undefined)).toBe(expected);
  });

  // Fails if someone checks a cited page by its host alone: a page on
  // github.com/other would pass for github.com/acme/tool's.
  it("refuses a page outside a path-scoped product's path", () => {
    const page = (seq: number, url: string) =>
      JSON.stringify({ seq, t: '2026-11-20T05:03:30.000Z', url });
    const onGithub = {
      ...browserRecord,
      pages: [
        page(1, 'https://github.com/acme/tool/issues'),
        page(2, 'https://github.com/other'),
      ].join('\n'),
      productHosts: ['github.com/acme/tool'],
    };
    expect(
      check({ result: 'done', steps: [step('pages', 1)] }, onGithub),
    ).toEqual({
      ok: true,
    });
    expect(
      check({ result: 'done', steps: [step('pages', 2)] }, onGithub),
    ).toEqual({
      ok: false,
      problems: [
        "step 1 cites pages line 2, a page on github.com, which is not one of the product's hosts",
      ],
    });
  });

  // Fails if someone makes `*` refuse a line with no request URL (the
  // proxy's tls_refused line): getting in, whose hosts are `*`, may cite
  // one as what stopped it.
  it('admits a line with no host under `*`', () => {
    const refused = JSON.stringify({
      seq: 3,
      phase: 'agent',
      event: { type: 'tls_refused', serverName: 'accounts.example.com' },
    });
    const anyHost = { ...record, network: refused, productHosts: ['*'] };
    expect(
      check({ result: 'not_made', steps: [step('network', 3)] }, anyHost),
    ).toEqual({
      ok: true,
    });
  });

  // Fails if someone holds every kind's steps to the order taken, or none:
  // a job's are (the sandbox tells the agent to reorder), while getting in
  // cites network lines that come in the order responses finished.
  it('holds the steps to the order taken only when asked, file by file', () => {
    const backwards = {
      result: 'done',
      steps: [step('pages', 3), step('pages', 2)],
    };
    expect(check(backwards, browserRecord)).toEqual({ ok: true });
    expect(check(backwards, { ...browserRecord, stepsInOrder: true })).toEqual({
      ok: false,
      problems: [
        'step 2 cites pages line 2, before line 3 that an earlier step cites: list the steps in the order you took them',
      ],
    });
    expect(
      check(
        { result: 'done', steps: [step('pages', 3), step('network', 39)] },
        {
          ...browserRecord,
          network: record.network,
          productHosts: ['mailer.test', 'docs.buildrunner.test'],
          stepsInOrder: true,
        },
      ),
    ).toEqual({ ok: true });
  });

  // Fails if someone drops the outcome-file rule from the shared check: a
  // job on the API or the web app citing its own stream line as the outcome
  // would pass in the sandbox and be ended as ours by the API.
  it('refuses an outcome on a file the surface does not take, and only then', () => {
    const done = {
      result: 'done',
      steps: [step('stream', 1)],
      outcome: { text: 'the page shows it', event: { file: 'stream', seq: 1 } },
    };
    expect(
      check(done, { ...record, outcomeFiles: ['network', 'pages'] }),
    ).toEqual({
      ok: false,
      problems: [
        "outcome.event cites stream line 1, but on this surface an outcome is the product's answer, never your own words: cite a network line (a request it accepted), or a pages line (a page it showed)",
      ],
    });
    expect(check(done)).toEqual({ ok: true });
  });

  // Each row fails if someone loosens or tightens which browser results
  // count as the product's answer on the web app: only a page-showing tool's
  // result, not failed, with its page on the product's hosts (parent's
  // ruling, 2026-11-21); a script's value, a typed echo and a shell's print
  // are the agent's own text.
  describe("the browser's own showing of the page as an outcome", () => {
    // Playwright's own header for the page a tool left the browser on.
    const mailer =
      '### Page\n- Page URL: https://mailer.test/emails\n- Page Title: Mailer';
    const lineOf = (
      tool: string,
      text: string,
      failed = false,
      input: Record<string, unknown> = {},
    ): string =>
      [
        JSON.stringify({
          seq: 2,
          t: '2026-11-08T22:58:00.000Z',
          event: {
            type: 'assistant',
            message: {
              content: [{ type: 'tool_use', id: 'toolu_1', name: tool, input }],
            },
          },
        }),
        JSON.stringify({
          seq: 3,
          t: '2026-11-08T22:58:01.000Z',
          event: {
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'toolu_1',
                  ...(failed ? { is_error: true } : {}),
                  content: [{ type: 'text', text }],
                },
              ],
            },
          },
        }),
      ].join('\n');
    const onWeb = (stream: string) => ({
      ...record,
      stream,
      productHosts: ['mailer.test'],
      outcomeFiles: ['network', 'pages', 'browser_result'],
    });
    const done = {
      result: 'done',
      steps: [step('stream', 3)],
      outcome: {
        text: 'the email is in the log',
        event: { file: 'stream', seq: 3 },
      },
    };
    it.each([
      ['a snapshot', 'mcp__playwright__browser_snapshot', mailer],
      ['a click', 'mcp__playwright__browser_click', mailer],
      ['a navigation', 'mcp__playwright__browser_navigate', mailer],
      ['a step back', 'mcp__playwright__browser_navigate_back', mailer],
      ['a hover', 'mcp__playwright__browser_hover', mailer],
    ])('takes %s of a product page', (_kind, tool, text) => {
      expect(check(done, onWeb(lineOf(tool, text)))).toEqual({ ok: true });
    });
    // Fails if someone drops tabs from the page-showing tools or asks the
    // wrong input of it: a new tab opened on a URL is the one tabs action
    // that makes Playwright write its page.
    it('takes a new tab opened on a product page', () => {
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_tabs', mailer, false, {
              action: 'new',
              url: 'https://mailer.test/emails',
            }),
          ),
        ),
      ).toEqual({ ok: true });
    });
    it('takes a wait for text the page shows', () => {
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_wait_for', mailer, false, {
              text: 'Email sent',
            }),
          ),
        ),
      ).toEqual({ ok: true });
    });
    it.each([
      ['for text to be gone', { textGone: 'Email sent' }],
      ['for a time only', { time: 2 }],
    ])('refuses a wait %s: its words are the agent’s', (_kind, input) => {
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_wait_for', mailer, false, input),
          ),
        ).ok,
      ).toBe(false);
    });
    it.each([
      [
        "a script's value",
        'mcp__playwright__browser_evaluate',
        '"the email was sent"',
      ],
      ['run code', 'mcp__playwright__browser_run_code', '"sent"'],
      [
        'a typed echo',
        'mcp__playwright__browser_type',
        `typed "hello"\n${mailer}`,
      ],
      [
        'a filled form',
        'mcp__playwright__browser_fill_form',
        `filled\n${mailer}`,
      ],
      [
        'a page on another site',
        'mcp__playwright__browser_snapshot',
        '### Page\n- Page URL: https://example.com/',
      ],
      ["a shell's print", 'Bash', mailer],
      [
        'a tab list with no page shown',
        'mcp__playwright__browser_tabs',
        '- 1: (current) [Example Domain](https://example.com/)',
      ],
      [
        'a page the product answered with an error',
        'mcp__playwright__browser_navigate',
        `${mailer}\n- HTTP status: 500`,
      ],
    ])('refuses %s', (_kind, tool, text) => {
      expect(check(done, onWeb(lineOf(tool, text))).ok).toBe(false);
    });
    // Fails if someone reads "Page URL:" or "HTTP status:" anywhere in the
    // result again: the product's own page saying those words would be
    // refused, though Playwright's header shows a product page that loaded.
    it('takes a product page whose own text says "Page URL:" and "HTTP status:"', () => {
      const text = `${mailer}\n### Snapshot\n\`\`\`yaml\n- paragraph [ref=e5]: "Page URL: https://example.com/ HTTP status: 500"\n\`\`\``;
      expect(
        check(done, onWeb(lineOf('mcp__playwright__browser_snapshot', text))),
      ).toEqual({ ok: true });
    });
    // Fails if someone reads "Page URL:" anywhere in the result again: page
    // text with no Playwright header would pass for a product page.
    it('refuses page text that says a product URL with no Playwright header', () => {
      const text =
        '### Snapshot\n```yaml\n- paragraph [ref=e5]: "- Page URL: https://mailer.test/emails"\n```';
      expect(
        check(done, onWeb(lineOf('mcp__playwright__browser_snapshot', text)))
          .ok,
      ).toBe(false);
    });
    // Fails if someone takes the last "### Page" section: a page on another
    // site could raise a dialog whose message writes a product page's
    // header after Playwright's own, under "Modal state".
    it("refuses another site's dialog that writes a product page's header", () => {
      const text = [
        '### Page',
        '- Page URL: https://example.com/',
        '### Modal state',
        '- ["alert" dialog with message "x',
        mailer,
        '"]: can be handled by browser_handle_dialog',
      ].join('\n');
      expect(
        check(done, onWeb(lineOf('mcp__playwright__browser_click', text))).ok,
      ).toBe(false);
    });
    // Fails if someone takes the first "### Page" section: the agent's own
    // wait text, which Playwright writes raw under "Result" before its
    // header, could pass another site for a product page.
    it("refuses a wait whose own text writes a product page's header", () => {
      const forged = `x\n${mailer}`;
      const text = [
        '### Result',
        `Waited for ${forged}`,
        '### Ran Playwright code',
        '```js',
        `await page.getByText(${JSON.stringify(forged)}).first().waitFor({ state: 'visible' });`,
        '```',
        '### Page',
        '- Page URL: https://example.com/echo',
      ].join('\n');
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_wait_for', text, false, {
              text: forged,
            }),
          ),
        ).ok,
      ).toBe(false);
    });
    // Fails if someone splits sections at any line terminator again (a
    // regex's `^` with the `m` flag): a title holding U+2028 would start a
    // section that carries off a product 404's status.
    it('refuses a product 404 whose title holds a line separator', () => {
      const text = [
        '### Page',
        '- Page URL: https://mailer.test/nope',
        '- Page Title: Not found\u2028### x',
        '- HTTP status: 404 Not Found',
      ].join('\n');
      expect(
        check(done, onWeb(lineOf('mcp__playwright__browser_navigate', text)))
          .ok,
      ).toBe(false);
    });
    // Fails if someone counts any tabs action given a URL: Playwright
    // ignores `url` outside "new", and a tab select writes no "### Page" of
    // its own, so an open dialog's message could write the only one while
    // the browser is on another site.
    it("refuses a tab select whose only page header is a dialog's", () => {
      const text = [
        '### Result',
        '- 0: (current) [Example Domain](https://example.com/)',
        '### Modal state',
        '- ["alert" dialog with message "x',
        mailer,
        '"]: can be handled by browser_handle_dialog',
      ].join('\n');
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_tabs', text, false, {
              action: 'select',
              index: 0,
              url: 'https://mailer.test/emails',
            }),
          ),
        ).ok,
      ).toBe(false);
    });
    // Fails if someone counts a new tab with no URL: Playwright writes no
    // "### Page" for it, so a header in the agent's own isolated-context
    // name, printed raw in the tab list, would be the only one.
    it('refuses a new tab with no URL whose context name writes a header', () => {
      const name = `a\n${mailer}\n### b`;
      const text = [
        '### Result',
        `- 0: [](about:blank)`,
        `- 1: (current) [](about:blank) [isolatedContext: ${name}]`,
      ].join('\n');
      expect(
        check(
          done,
          onWeb(
            lineOf('mcp__playwright__browser_tabs', text, false, {
              action: 'new',
              isolatedContext: name,
            }),
          ),
        ).ok,
      ).toBe(false);
    });
    // Fails if someone drops the isolated-context rule: the agent's own
    // context name, printed raw before the status line, could start a
    // section that carries off a product 404's status.
    it('refuses a product 404 in a tab whose context name splits the header', () => {
      const text = [
        '### Page',
        '- Page URL: https://mailer.test/nope',
        '- Page Title: Not found',
        '- Isolated context: a',
        '### b',
        '- HTTP status: 404 Not Found',
      ].join('\n');
      expect(
        check(done, onWeb(lineOf('mcp__playwright__browser_navigate', text)))
          .ok,
      ).toBe(false);
    });
    it('refuses a browser call that failed', () => {
      expect(
        check(
          done,
          onWeb(lineOf('mcp__playwright__browser_click', mailer, true)),
        ).ok,
      ).toBe(false);
    });
  });
});
