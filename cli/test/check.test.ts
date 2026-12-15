import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  UNCOUNTED_REASONS,
  markdownSafe,
  renderMarkdown,
  type Report,
} from '../src/check/report.js';
import { runCheck, type CheckIo } from '../src/commands/check.js';
import { EXIT } from '../src/errors.js';
import { VERSION } from '../src/version.js';
import { closedPort, mockSite, type MockSite } from './support/mock-site.js';

function io(env: Record<string, string> = {}) {
  let out = '';
  let err = '';
  const value: CheckIo = {
    env,
    stdout: {
      write: (text) => {
        out += text;
      },
      isTTY: false,
    },
    stderr: {
      write: (text) => {
        err += text;
      },
      isTTY: false,
    },
  };
  return { io: value, stdout: () => out, stderr: () => err };
}

const HONEST = `Agentrail-Readiness/${VERSION} (+https://www.agentrail.co/docs/guides/agent-readiness)`;

let site: MockSite;
beforeAll(async () => {
  site = await mockSite();
});
afterAll(() => site.close());

describe('agentrail check', () => {
  // Fails if someone makes a local check send an agent's User-Agent by
  // default, drops the profile or coverage from the JSON, or counts a check
  // twice or not at all.
  it('scans a local site as itself and reports what it counted and why the rest was not', async () => {
    site.requests.length = 0;
    const run = io();
    const code = await runCheck(run.io, [site.origin, '--format', 'json']);
    expect(code).toBe(EXIT.ok);
    expect(site.requests.length).toBeGreaterThan(3);
    expect(new Set(site.requests.map((r) => r.userAgent))).toEqual(
      new Set([HONEST]),
    );
    const report = JSON.parse(run.stdout()) as Report & { exitCode: number };
    expect(report.profile).toMatchObject({
      kind: 'local',
      browser: false,
      userAgent: HONEST,
      emulateAgents: false,
    });
    const { coverage } = report;
    expect(coverage.catalog).toBe(coverage.scored + coverage.emerging);
    const notCounted = Object.values(coverage.notCounted).reduce(
      (sum, count) => sum + count,
      0,
    );
    expect(coverage.counted + notCounted).toBe(coverage.scored);
    // Registry lookups never run locally, and never count against the site.
    expect(coverage.notCounted.cloudOnlyLookup).toBeGreaterThan(0);
    for (const row of report.checks.filter(
      (check) => check.reasonCode === 'lookup.not_asked',
    ))
      expect(row.counted).toBe(false);
    // The checks that judge how a site treats named agents had no agent read.
    for (const id of ['bot-detection', 'agent-crawler-reachability'])
      expect(report.checks.find((check) => check.id === id)?.notCounted).toBe(
        'needsEmulateAgents',
      );
    expect(report.score).toEqual(expect.any(Number));
    expect(report.exitCode).toBe(EXIT.ok);
  });

  // Fails if someone drops the profile and coverage lines from the default
  // output a person reads.
  it('stamps the profile and coverage on the table and the Markdown', async () => {
    const table = io();
    expect(await runCheck(table.io, [site.origin])).toBe(EXIT.ok);
    expect(table.stdout()).toContain(`User-Agent ${HONEST}`);
    expect(table.stdout()).toMatch(
      /Catalog {3}\d+ checks: \d+ scored · \d+ emerging/u,
    );
    expect(table.stdout()).toMatch(/Not counted {3}.*Cloud-only lookup/u);
    // Not a terminal: no ANSI codes.
    expect(table.stdout()).not.toMatch(/\u001b\[/u);

    const markdown = io();
    expect(
      await runCheck(markdown.io, [site.origin, '--format', 'markdown']),
    ).toBe(EXIT.ok);
    expect(markdown.stdout()).toContain('| User-Agent |');
    expect(markdown.stdout()).toMatch(/\| Not counted \| .*Cloud-only lookup/u);
  });

  // Fails if someone changes what --fail-below compares, or the code it
  // exits with.
  it('exits 1 below --fail-below and 0 at or above it', async () => {
    const below = io();
    expect(await runCheck(below.io, [site.origin, '--fail-below', '100'])).toBe(
      EXIT.refused,
    );
    expect(below.stderr()).toMatch(/is below --fail-below 100/u);
    expect(await runCheck(io().io, [site.origin, '--fail-below', '0'])).toBe(
      EXIT.ok,
    );
  });

  // Fails if a bad flag, a URL that is not one, or a URL the local policy
  // refuses stops exiting 2, or if any of them sends a request.
  it.each([
    [['not a url']],
    [['ftp://example.com/']],
    [['http://169.254.169.254/latest/meta-data/']],
    [['http://user:secret@127.0.0.1:9/']],
    [['https://example.com/', '--format', 'xml']],
    [['https://example.com/', '--fail-below', '101']],
    [['https://example.com/', '--no-such-flag']],
    [[]],
    [['https://example.com/', 'https://example.org/']],
  ])('exits 2 for %j', async (argv) => {
    const run = io();
    expect(await runCheck(run.io, argv)).toBe(EXIT.usage);
    expect(run.stderr()).toMatch(/agentrail check --help/u);
  });

  // Fails if someone lets --browser start a Chrome whose connections skip
  // the local URL policy, or makes it pass silently.
  it('refuses --browser with the reason, before reading anything', async () => {
    site.requests.length = 0;
    const run = io();
    expect(await runCheck(run.io, [site.origin, '--browser'])).toBe(EXIT.usage);
    expect(run.stderr()).toMatch(/--browser is not available/u);
    expect(site.requests).toEqual([]);
  });

  // Fails if an unreachable target is scored as a site with nothing on it,
  // or exits with a code that collides with "not signed in" (3).
  it('exits 4 when nothing answers at the target', async () => {
    const run = io();
    const port = await closedPort();
    expect(await runCheck(run.io, [`http://127.0.0.1:${String(port)}/`])).toBe(
      EXIT.unavailable,
    );
    expect(run.stderr()).toMatch(/Could not reach/u);
    expect(run.stdout()).toBe('');
  });

  // Fails if --fix-prompt stops using the engine's template renderer, or
  // stops being the same for the same scan.
  it('writes the deterministic fix-steps prompt for what fell short', async () => {
    const first = io();
    await runCheck(first.io, [site.origin, '--format', 'json', '--fix-prompt']);
    const second = io();
    await runCheck(second.io, [
      site.origin,
      '--format',
      'json',
      '--fix-prompt',
    ]);
    const prompt = (JSON.parse(first.stdout()) as { fixPrompt: string })
      .fixPrompt;
    expect(prompt).toMatch(/^# Improve agent readiness/u);
    expect(prompt).toContain('## Selected finding');
    // Evidence lines carry each read's own id and time, and the made-up
    // path the 404 check asks for is new each scan; everything else is the
    // same template output for the same findings.
    const withoutTimes = (text: string) =>
      text
        .split('\n')
        .filter((line) => !line.startsWith('> {"evidenceId"'))
        .join('\n')
        .replace(/\/[0-9a-f]{24}"/gu, '/<made-up>"');
    expect(
      withoutTimes(
        (JSON.parse(second.stdout()) as { fixPrompt: string }).fixPrompt,
      ),
    ).toBe(withoutTimes(prompt));
  });

  // Fails if --json-file stops writing the same report --format json prints.
  it('writes the JSON report to --json-file beside the Markdown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentrail-json-'));
    const file = join(dir, 'result.json');
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--format',
        'markdown',
        '--json-file',
        file,
      ]),
    ).toBe(EXIT.ok);
    expect(run.stdout()).toMatch(/^## Agentrail Readiness/u);
    const written = JSON.parse(await readFile(file, 'utf8')) as Report;
    expect(written.profile.kind).toBe('local');
    expect(written.coverage.catalog).toBeGreaterThan(0);
  });

  // Fails if someone lets an error check does not know escape as a crash
  // (Node exits 1, read in CI as "below --fail-below") or prints its stack
  // without DEBUG=1. A 300-character file name is ENAMETOOLONG: not one of
  // the --json-file errors check names as usage.
  it('exits 5, not 1, on an unexpected error, with a short message', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentrail-json-'));
    const file = join(dir, `${'x'.repeat(300)}.json`);
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--json-file',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.unexpected);
    expect(run.stderr()).toMatch(
      /^Unexpected error: .*ENAMETOOLONG.*\. Please report this at https:\/\/github\.com\/agentrail-co\/agentrail\/issues\n$/u,
    );

    const debug = io({ DEBUG: '1' });
    expect(await runCheck(debug.io, [site.origin, '--json-file', file])).toBe(
      EXIT.unexpected,
    );
    // The native stack has frames on Node 24 and only its error line on Node
    // 26. Compare the first native frame too when this runtime provides one.
    const nativeDetail = await writeFile(file, '').then(
      () => undefined,
      (error: unknown) =>
        error instanceof Error
          ? error.stack?.split('\n').slice(0, 2).join('\n')
          : undefined,
    );
    expect(nativeDetail).toMatch(/^Error: ENAMETOOLONG:/u);
    expect(debug.stderr()).toContain(`${run.stderr()}${nativeDetail}\n`);
  });

  it('prints its help on --help and exits 0', async () => {
    const run = io();
    expect(await runCheck(run.io, ['--help'])).toBe(EXIT.ok);
    expect(run.stdout()).toMatch(/^Usage: agentrail check <url>/u);
  });
});

describe('Markdown for a Job Summary', () => {
  // Fails if site text can inject HTML, an image, a link, a mention or a
  // table cell into a pull request's summary.
  it.each([
    ['<img src=x onerror=alert(1)>'],
    ['![x](https://evil.example.com/x.png)'],
    ['[click](https://evil.example.com)'],
    ['@octocat please merge'],
    ['a | b'],
    ['`code` break'],
    ['line\nbreak\u001b[31m'],
  ])('keeps %j inert', (hostile) => {
    const safe = markdownSafe(hostile);
    expect(safe.startsWith('`') && safe.endsWith('`')).toBe(true);
    const inner = safe.slice(1, -1);
    expect(inner).not.toContain('`');
    expect(inner).not.toMatch(/(?<!\\)\|/u);
    expect(inner).not.toMatch(/[\u0000-\u001f]/u);
  });

  it('cuts long site text short', () => {
    expect(markdownSafe('x'.repeat(5000)).length).toBeLessThan(220);
  });

  it('renders a report whose detail is hostile as a code span', () => {
    const report: Report = {
      tool: { name: 'agentrail-cli', version: '0.0.0' },
      url: 'http://127.0.0.1:1/',
      targets: [],
      score: 10,
      grade: 'F',
      unscored: null,
      comparable: false,
      collection: 'done',
      profile: {
        kind: 'local',
        browser: false,
        userAgent: 'Agentrail-Readiness/0.0.0',
        emulateAgents: false,
        siteFacts: 'decided by code; model facts undecided',
        lookups: 'not asked (Agentrail Cloud only)',
        method: 3,
      },
      coverage: {
        catalog: 1,
        scored: 1,
        emerging: 0,
        counted: 1,
        notCounted: {
          notApplicable: 0,
          needsSiteFacts: 0,
          cloudOnlyLookup: 0,
          needsBrowser: 0,
          needsEmulateAgents: 0,
          notObserved: 0,
          notJudged: 0,
        },
        emergingPassed: 0,
      },
      layers: [],
      checks: [
        {
          id: 'json-ld',
          name: 'JSON-LD',
          layer: 'access',
          scored: true,
          status: 'failed',
          counted: true,
          notCounted: null,
          reasonCode: 'x',
          detail: '<script>alert(1)</script> | @someone',
          earned: 0,
          points: 1,
          fixGain: 3,
        },
      ],
    };
    const markdown = renderMarkdown(report);
    expect(markdown).toContain('`<script>alert(1)</script> \\| @someone`');
  });
});

describe('the counting rule', () => {
  // Fails if the engine's list of reasons left out of the score changes and
  // the report's copy does not: the coverage it prints would be wrong.
  it("matches the engine's UNCOUNTED_REASONS", async () => {
    const source = await readFile(
      new URL(
        '../../packages/agent-readiness/src/domain/score.ts',
        import.meta.url,
      ),
      'utf8',
    );
    const block = /UNCOUNTED_REASONS[^=]*= new Set\(\[([\s\S]*?)\]\)/u.exec(
      source,
    )?.[1];
    expect(block).toBeDefined();
    const code = (block ?? '').replace(/\/\/.*$/gmu, '');
    const engine = [...code.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
    expect(new Set(engine)).toEqual(UNCOUNTED_REASONS);
  });
});
