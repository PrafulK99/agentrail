import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { compareBaseline, parseBaseline } from '../src/check/baseline.js';
import { plainPrompt, rerunCommand } from '../src/check/fix-prompt.js';
import {
  UNCOUNTED_REASONS,
  markdownSafe,
  renderMarkdown,
  type CheckRow,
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

type JsonReport = Report & {
  exitCode: number;
  baseline?: ReturnType<typeof compareBaseline>;
  fixPrompt?: string;
};

describe('agentrail check --baseline', () => {
  let dir: string;
  let saved: JsonReport;
  /** A counted check that passes on the mock site, and one that falls short. */
  let passing: string;
  let short: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'agentrail-baseline-'));
    const file = join(dir, 'saved.json');
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--json-file',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.ok);
    saved = JSON.parse(await readFile(file, 'utf8')) as JsonReport;
    passing =
      saved.checks.find((row) => row.counted && row.status === 'passed')?.id ??
      '';
    short =
      saved.checks.find((row) => row.counted && row.status !== 'passed')?.id ??
      '';
    expect(passing).not.toBe('');
    expect(short).not.toBe('');
  });

  /** The saved report, changed by `edit`, written to a file of its own. */
  async function baselineFile(
    name: string,
    edit: (report: JsonReport) => void,
  ): Promise<string> {
    const copy = structuredClone(saved);
    edit(copy);
    const file = join(dir, `${name}.json`);
    await writeFile(file, JSON.stringify(copy));
    return file;
  }

  const setStatus = (
    report: JsonReport,
    id: string,
    status: CheckRow['status'],
  ) => {
    const row = report.checks.find((each) => each.id === id);
    if (row === undefined) throw new Error(`no check ${id}`);
    (row as { status: CheckRow['status'] }).status = status;
  };

  // Fails if someone compares only scores: a check that passed and now falls
  // short is a regression even when the score went up.
  it('exits 1 when a check that passed in the baseline falls short now', async () => {
    const file = await baselineFile('newly-failing', (report) => {
      setStatus(report, short, 'passed');
      (report as { score: number }).score = (saved.score ?? 0) - 1;
    });
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--baseline',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.refused);
    const report = JSON.parse(run.stdout()) as JsonReport;
    expect(report.exitCode).toBe(EXIT.refused);
    expect(report.baseline).toMatchObject({
      scoreDelta: 1,
      regressed: true,
      newlyFailing: [expect.objectContaining({ id: short, from: 'passed' })],
      newlyFixed: [],
      profileMismatch: [],
    });
    expect(run.stderr()).toContain(
      `Regressed against the baseline: newly falling short: ${short}.`,
    );
  });

  // Fails if someone stops exiting 1 on a lower score, or prints the delta
  // without its sign.
  it('exits 1 when the score dropped, and shows the delta in every format', async () => {
    const file = await baselineFile('higher', (report) => {
      (report as { score: number }).score = (saved.score ?? 0) + 4;
    });
    const json = io();
    expect(
      await runCheck(json.io, [
        site.origin,
        '--baseline',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.refused);
    expect((JSON.parse(json.stdout()) as JsonReport).baseline).toMatchObject({
      score: (saved.score ?? 0) + 4,
      scoreDelta: -4,
      regressed: true,
      newlyFailing: [],
    });
    expect(json.stderr()).toContain(
      'Regressed against the baseline: score -4.',
    );

    const table = io();
    expect(await runCheck(table.io, [site.origin, '--baseline', file])).toBe(
      EXIT.refused,
    );
    expect(table.stdout()).toContain(
      `  Baseline  ${String((saved.score ?? 0) + 4)} → ${String(saved.score)} (-4) · 0 newly falling short · 0 newly fixed`,
    );

    const markdown = io();
    expect(
      await runCheck(markdown.io, [
        site.origin,
        '--baseline',
        file,
        '--format',
        'markdown',
      ]),
    ).toBe(EXIT.refused);
    expect(markdown.stdout()).toMatch(
      /^## Agentrail Readiness: .* · -4 against the baseline\n/u,
    );
    expect(markdown.stdout()).toContain('### Compared with the baseline');
    expect(markdown.stdout()).toContain('**Regressed.**');
  });

  // Fails if someone makes an improvement exit 1, or stops listing what was
  // fixed.
  it('exits 0 on an improvement and lists the checks it fixed', async () => {
    const file = await baselineFile('improved', (report) => {
      setStatus(report, passing, 'failed');
      (report as { score: number }).score = (saved.score ?? 0) - 3;
    });
    const json = io();
    expect(
      await runCheck(json.io, [
        site.origin,
        '--baseline',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.ok);
    expect((JSON.parse(json.stdout()) as JsonReport).baseline).toMatchObject({
      scoreDelta: 3,
      regressed: false,
      newlyFailing: [],
      newlyFixed: [
        expect.objectContaining({ id: passing, from: 'failed', to: 'passed' }),
      ],
    });
    expect(json.stderr()).not.toContain('Regressed');

    const markdown = io();
    await runCheck(markdown.io, [
      site.origin,
      '--baseline',
      file,
      '--format',
      'markdown',
    ]);
    expect(markdown.stdout()).toContain('No regression.');
    expect(markdown.stdout()).toContain(`| newly fixed | \`${passing}\` |`);
    expect(markdown.stdout()).toMatch(/· \+3 against the baseline/u);
  });

  // Fails if someone reads an unchanged run as a change.
  it('exits 0 with a zero delta against its own earlier report', async () => {
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--baseline',
        join(dir, 'saved.json'),
        '--format',
        'json',
      ]),
    ).toBe(EXIT.ok);
    expect((JSON.parse(run.stdout()) as JsonReport).baseline).toEqual({
      url: saved.url,
      score: saved.score,
      scoreDelta: 0,
      scoreLost: false,
      newlyFailing: [],
      newlyFixed: [],
      profileMismatch: [],
      regressed: false,
    });
  });

  // Fails if someone drops the warning when the two runs were not made the
  // same way, or turns it into a failure on its own.
  it('warns when the baseline was made with another profile', async () => {
    const file = await baselineFile('emulated', (report) => {
      (report.profile as { emulateAgents: boolean }).emulateAgents = true;
    });
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--baseline',
        file,
        '--format',
        'json',
      ]),
    ).toBe(EXIT.ok);
    expect(
      (JSON.parse(run.stdout()) as JsonReport).baseline?.profileMismatch,
    ).toEqual(['emulateAgents (baseline true, now false)']);
    expect(run.stderr()).toContain("The baseline's profile differs");
  });

  // Fails if --baseline hides --fail-below, or the other way round.
  it('names both reasons when the score is below --fail-below and regressed', async () => {
    const file = await baselineFile('both', (report) => {
      (report as { score: number }).score = 100;
    });
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--baseline',
        file,
        '--fail-below',
        '100',
      ]),
    ).toBe(EXIT.refused);
    expect(run.stderr()).toContain('is below --fail-below 100');
    expect(run.stderr()).toContain('Regressed against the baseline');
  });

  // Fails if a baseline that cannot be used is ignored (the run would pass
  // without comparing anything), exits other than 2, or is found out only
  // after the site was read.
  it.each([
    ['a missing file', 'missing', /could not be read \(ENOENT\)/u],
    ['a Markdown summary', 'markdown', /it is not JSON/u],
    ['another JSON file', 'other', /"tool\.name" is not "agentrail-cli"/u],
    ['a report without checks', 'no-checks', /"checks" is not a list/u],
    ['a check with an unknown status', 'bad-status', /"checks\[0\]" lacks/u],
  ])('exits 2 for %s, before reading the site', async (_, kind, message) => {
    const file = join(dir, `invalid-${kind}.json`);
    if (kind === 'markdown')
      await writeFile(file, '## Agentrail Readiness: 70/100\n');
    if (kind === 'other') await writeFile(file, '{"name":"some-package"}');
    if (kind === 'no-checks')
      await writeFile(file, JSON.stringify({ ...saved, checks: undefined }));
    if (kind === 'bad-status')
      await writeFile(
        file,
        JSON.stringify({
          ...saved,
          checks: [{ id: 'x', status: 'great', counted: true }],
        }),
      );
    site.requests.length = 0;
    const run = io();
    expect(await runCheck(run.io, [site.origin, '--baseline', file])).toBe(
      EXIT.usage,
    );
    expect(run.stderr()).toMatch(message);
    expect(run.stderr()).toContain(`--baseline ${file} cannot be used`);
    expect(run.stdout()).toBe('');
    expect(site.requests).toEqual([]);
  });

  // Fails if someone counts a lost score as no change, an emerging check (never
  // scored) as a regression, or a check the baseline's catalog did not have.
  it('compares only counted checks both runs have, and a lost score regresses', () => {
    const row = (id: string, status: CheckRow['status'], counted: boolean) =>
      ({
        id,
        name: id,
        layer: 'access',
        scored: counted,
        status,
        counted,
      }) as CheckRow;
    const now = {
      ...saved,
      score: null,
      checks: [
        row('emerging', 'failed', false),
        row('new-check', 'failed', true),
      ],
    } as Report;
    const before = parseBaseline({
      ...saved,
      score: 60,
      checks: [{ id: 'emerging', status: 'passed', counted: false }],
    });
    expect(compareBaseline(before, now)).toMatchObject({
      scoreDelta: null,
      scoreLost: true,
      newlyFailing: [],
      regressed: true,
    });
  });
});

describe('agentrail check footers', () => {
  // Fails if someone drops the pointer to the full score from the table or
  // the attribution from a Job Summary or PR comment.
  it('ends the table with the Cloud line and the Markdown with its attribution', async () => {
    const table = io();
    await runCheck(table.io, [site.origin]);
    expect(table.stdout()).toMatch(
      /\n {2}Cloud {9}Full score \(rendered pages, registry lookups, site facts\): https:\/\/www\.agentrail\.co\/agent-readiness\n$/u,
    );
    const markdown = io();
    await runCheck(markdown.io, [
      site.origin,
      '--format',
      'markdown',
      '--fix-prompt',
    ]);
    expect(markdown.stdout()).toMatch(
      /<\/details>\n\nGenerated by \[agentrail-cli\]\(https:\/\/github\.com\/agentrail-co\/agentrail\) · \[what these checks mean\]\(https:\/\/www\.agentrail\.co\/docs\/guides\/agent-readiness\)\n$/u,
    );
  });
});

describe('agentrail check --fix-prompt-only', () => {
  // Fails if someone lets the table, a heading or a separator into the
  // piped prompt, or stops writing it as plain text.
  it('prints only the prompt, as plain text that ends by re-running the check', async () => {
    const run = io();
    expect(await runCheck(run.io, [site.origin, '--fix-prompt-only'])).toBe(
      EXIT.ok,
    );
    const prompt = run.stdout();
    expect(prompt).toMatch(/^# Improve agent readiness\n/u);
    expect(prompt).not.toContain('Agentrail Readiness');
    expect(prompt).not.toContain('-----');
    expect(prompt).not.toMatch(/&#\d+;/u);
    expect(prompt).toContain('"targets":[{"id":"website"');
    expect(prompt).not.toContain('request a new readiness scan');
    expect(prompt).toContain(
      `re-run \`npx agentrail-cli check '${site.origin}/'\` to verify the fixes.`,
    );
  });

  // Fails if --fix-prompt-only silently ignores a --format it was given.
  it('exits 2 with --format', async () => {
    const run = io();
    expect(
      await runCheck(run.io, [
        site.origin,
        '--fix-prompt-only',
        '--format',
        'json',
      ]),
    ).toBe(EXIT.usage);
    expect(run.stderr()).toMatch(/takes no --format/u);
  });
});

describe('the fix-steps prompt as plain text', () => {
  // Fails if someone decodes twice (a literal "&#91;" in site data would turn
  // into "["), decodes outside quoted lines, or lets a C1 control through.
  it('restores the quoted JSON exactly, once', () => {
    expect(
      plainPrompt(
        '> {&#34;x&#34;:&#91;&#38;#91;&#60;b&#62;&#96;&#92;&#92;n&#93;}\n&#91;template&#93;',
      ),
    ).toBe('> {&#34;x&#34;:[&#91;<b>`\\\\n]}\n&#91;template&#93;');
    expect(plainPrompt('> "a\u009b31mb"')).toBe('> "a\\u009b31mb"');
  });

  // Fails if someone drops a surface or --emulate-agents from the command a
  // coding agent re-runs, or lets a URL close the code span around it.
  it('re-runs the same targets the same way', () => {
    expect(
      rerunCommand(
        [
          { id: 'app', kind: 'app', url: 'https://api.example.com/' },
          { id: 'docs', kind: 'docs', url: 'https://docs.example.com/' },
          { id: 'website', kind: 'website', url: 'https://example.com/?q=`x`' },
        ],
        true,
      ),
    ).toBe(
      "npx agentrail-cli check 'https://example.com/?q=%60x%60' --api 'https://api.example.com/' --docs 'https://docs.example.com/' --emulate-agents",
    );
  });
});

const hostileReport: Report = {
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
    const report = hostileReport;
    const markdown = renderMarkdown(report);
    expect(markdown).toContain('`<script>alert(1)</script> \\| @someone`');
  });

  // Fails if someone drops the fence-breaking: a line of four backticks in
  // the prompt would close the fence and render the rest as Markdown.
  it('keeps a fix-steps prompt inside its fence', () => {
    const markdown = renderMarkdown(hostileReport, {
      fixPrompt: 'before\n````\n<img src=x onerror=alert(1)>\n',
    });
    const fenced = markdown.split('````text\n')[1]?.split('\n````\n')[0];
    expect(fenced).toContain('<img src=x onerror=alert(1)>');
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
