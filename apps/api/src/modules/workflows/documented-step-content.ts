import {
  isProductHost,
  type AttributeValue,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotSurface,
  type WorkflowStepMatch,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

import { ownedDomainsOf, recordedHosts } from '../../domain/product-hosts.js';
import { shellWords } from '../simulations/journey-stages.js';

/**
 * A documented step (decision F, 2026-11-08) as the record shows it, each
 * kind against its own part of the record:
 *
 * - api_call: a request, its method, host and path read from the docs'
 *   action, on a host of the company's own domain;
 * - cli_command: a command, the docs' words up to the first placeholder;
 * - config_edit: the repository's file at the end of the run (the agent's
 *   diff) holding the docs' first line;
 * - sdk_call: a request to one of the company's API hosts, or the SDK's
 *   package installed;
 * - ui_action: a browser step on the docs' page, on the company's domain.
 *
 * A step whose docs give nothing a record could show (a request to another
 * company's host, a config edit with no file, a click with no page) gets no
 * match, and the validator refuses a draft that makes it a step.
 */

export type DocumentedStep = AttributeValue<'documented_step'>;

export interface DocumentedMatch {
  readonly surface: SimulationSurface;
  readonly match: WorkflowStepMatch;
  /** The vault facts the match was read from besides the step itself. */
  readonly from: readonly string[];
}

/**
 * Whether an address is the company's own, by the one rule every reader of
 * the record's hosts uses (`domain/product-hosts.ts`): a host under one of
 * the company's own domains (its key's, unless its site only shares it), or
 * a place under a path on a host it shares, under that path. A company
 * whose site is github.com/acme/tool owns none of github.com, only
 * github.com/acme/tool; Mailer owns all of mailer.example.com, as before.
 */
function owned(
  snapshot: BrandVaultSnapshot,
  host: string,
  path: string,
): boolean {
  const name = host.toLowerCase().replace(/:\d+$/, '');
  return isProductHost(ownEntriesOf(snapshot), name, path);
}

/** A snapshot's own places, read once per snapshot. */
const ownEntries = new WeakMap<BrandVaultSnapshot, readonly string[]>();

function ownEntriesOf(snapshot: BrandVaultSnapshot): readonly string[] {
  const known = ownEntries.get(snapshot);
  if (known !== undefined) return known;
  const entries = [
    ...ownedDomainsOf(snapshot).map((domain) => `*.${domain}`),
    ...recordedHosts(snapshot).filter((entry) => entry.includes('/')),
  ];
  ownEntries.set(snapshot, entries);
  return entries;
}

const URL_IN_TEXT = /https?:\/\/[^\s"'`<>()\\]+/;

/** The first URL in the text, when it parses. */
function firstUrl(text: string): URL | undefined {
  const found = URL_IN_TEXT.exec(text)?.[0].replace(/[.,;:]+$/, '');
  return found !== undefined && URL.canParse(found)
    ? new URL(found)
    : undefined;
}

/**
 * The URL's path as the docs wrote it: `URL` encodes a `{scanId}`
 * placeholder as `%7BscanId%7D`, which the judge's path match
 * (workflow-evaluation.ts, `pathMatches`) reads as literal text, so a run's
 * `GET /v1/leaderboard/scans/01ab…` could never reach the step (Agentrail's
 * gate, prod 2026-11-10). Only the braces are put back.
 */
function documentedPath(url: URL): string {
  return (
    url.pathname
      .replace(/%7B/gi, '{')
      .replace(/%7D/gi, '}')
      .split('/')
      // In a path any number is an id (`/projects/42/deploy`): a placeholder
      // costs nothing there, where in a check text `200` or `3000` is real.
      .map((segment) =>
        /^\d+$/.test(segment) || isExampleValue(segment) ? '{id}' : segment,
      )
      .join('/')
  );
}

/**
 * A value the docs page made up for its example, never the next run's: a
 * UUID, a long run of hex, a long number (six digits or more), a prefixed id
 * such as `re_c1tpEyD8Uxc6` or `cus_NffrFeUfNV2Hib`, or a long random token
 * of upper and lower case letters and digits. A status code (`200`), a port
 * (`3000`), a version, a year, or a slug such as `oauth2-authorize` or
 * `buildrunner-16vcpu-ubuntu-2404` is the next run's too, so it is kept. In
 * a path an example value becomes a `{id}` placeholder; an example response
 * holding one is not kept as a check.
 */
export function isExampleValue(text: string): boolean {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      text,
    ) ||
    /^[0-9a-f]{16,}$/i.test(text) ||
    /^\d{6,}$/.test(text) ||
    (/^[a-z]{2,8}_[A-Za-z0-9]{8,}$/.test(text) && /\d/.test(text)) ||
    (/^[A-Za-z0-9]{16,}$/.test(text) &&
      /\d/.test(text) &&
      /[a-z]/.test(text) &&
      /[A-Z]/.test(text))
  );
}

/** Whether a docs example's text holds a value only the example had. */
export function holdsExampleValue(text: string): boolean {
  return (text.match(/[A-Za-z0-9_-]+/g) ?? []).some(isExampleValue);
}

/** `curl -X POST url`, `--request POST`, `POST url`; a body alone means POST. */
function methodOf(action: string): string {
  const flag = /(?:-X|--request)\s+([A-Za-z]+)/.exec(action)?.[1];
  if (flag !== undefined) return flag.toUpperCase();
  const leading = /^\s*(GET|POST|PUT|PATCH|DELETE)\s/i.exec(action)?.[1];
  if (leading !== undefined) return leading.toUpperCase();
  return /\s(-d|--data[\w-]*|-F|--form)\s/.test(action) ? 'POST' : 'GET';
}

/**
 * Where the docs' command stops being one command: a word meant to be
 * replaced (`<key>`, `{id}`, `$TOKEN`, `...`, the docs' own domain or key
 * `example.com`, `YOUR_API_KEY`, or an `example.com` address), a shell
 * operator, as in Buildrunner's `buildrunner cache list | delete | clear`, or
 * a comment (parcelbox-sh.example's `export PARCELBOX_API_URL=… # the default`).
 */
function endsCommand(word: string): boolean {
  return (
    /[<>{}$|;&]|\.\.\./.test(word) ||
    /(^|[^a-z])your[-_]?[a-z]/i.test(word) ||
    /(^|[^a-z0-9-])example\.(com|net|org)\b/i.test(word)
  );
}

/**
 * Shell builtins that only change the shell the agent types in, never run a
 * program: a record's command step for one shows no use of the product
 * (parcelbox-sh.example's docs set `export PARCELBOX_API_KEY=ibk_...` as a step).
 */
const SHELL_ONLY = new Set([
  'export',
  'set',
  'unset',
  'source',
  '.',
  'cd',
  'alias',
]);

/**
 * The docs' command: its first line without a prompt, up to the first
 * placeholder. None for a line that runs no program: a shell builtin.
 */
export function commandWords(action: string): string[] {
  const line =
    action
      .split('\n')
      .map((each) => unquoted(each.trim()))
      .find((each) => each !== '' && !each.startsWith('#')) ?? '';
  // Without its line continuation (`\` at the end), which an agent's
  // one-line command never has; a backslash inside an argument stays.
  const words = shellWords(
    withoutComment(line.replace(/^\$\s+/, '').replace(/\s+\\$/, '')),
  );
  if (words[0] !== undefined && SHELL_ONLY.has(words[0])) return [];
  const cut = words.findIndex(endsCommand);
  return cut === -1 ? words : words.slice(0, cut);
}

/**
 * The line up to its comment: a `#` that starts a word outside quotes and
 * isn't escaped (parcelbox-sh.example's `export … # the default`). A quoted or
 * escaped one is an argument (`git tag '#release'`), so this reads the line
 * while its quoting is still there, before `shellWords` removes it.
 */
function withoutComment(line: string): string {
  let quote: string | undefined;
  // Whether the last character ended a word: unquoted, unescaped space, or
  // the line's start. An escaped space (`hello\\ #release`) is part of the
  // word, so the `#` after it is too.
  let atWordStart = true;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index] ?? '';
    const wordStart = atWordStart;
    atWordStart = false;
    if (quote === "'") {
      if (character === "'") quote = undefined;
    } else if (character === '\\') {
      index += 1;
    } else if (quote === '"') {
      if (character === '"') quote = undefined;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (/\s/.test(character)) {
      atWordStart = true;
    } else if (character === '#' && wordStart) {
      return line.slice(0, index).trimEnd();
    }
  }
  return line;
}

/** The docs' text without the code formatting around it: `` `buildrunner auth status` ``. */
function unquoted(text: string): string {
  const match = /^`([^`]+)`$/.exec(text);
  return match?.[1] ?? text;
}

/**
 * A file path the docs name as where a step happens: one word with an
 * extension (`example.mts`), or a repository path, with or without one
 * (`.github/workflows/ci.yml`, `scripts/setup`). Free text ("terminal",
 * "Mailer Node.js SDK") and globs are not files.
 */
export function configFile(surface: string): string | undefined {
  const path = surface.trim().replace(/^\.\//, '');
  const withExtension = /^[\w.-]+(\/[\w.-]+)*\.[A-Za-z0-9]+$/;
  const repositoryPath = /^[\w.-]+(\/[\w.-]+)+$/;
  return withExtension.test(path) || repositoryPath.test(path)
    ? path
    : undefined;
}

/**
 * The docs' change as a pattern: the first of its lines the file doesn't
 * already hold before the step, with any spacing, escaped. A block's first
 * line is often one every such file has: Buildrunner's sharded test job
 * starts with `jobs:`, which the starting workflow holds, so a run that did
 * nothing read done (local, 2026-11-09); its first new line is
 * `runs-on: buildrunner-16vcpu-ubuntu-2404`. When the file holds every line,
 * or there is no file, the first line: the validator refuses a check the
 * starting file already passes.
 */
export function linePattern(
  action: string,
  before?: string,
): string | undefined {
  const patterns = action
    .split('\n')
    .map((each) =>
      unquoted(each.trim())
        .replace(/^-\s+/, '')
        // A trailing comment is not part of the edit: the docs mark their
        // diff lines with one (Buildrunner's quickstart:
        // `runs-on: buildrunner-2vcpu-ubuntu-2404 # [!code ++]`).
        .replace(/\s+#\s.*$/, ''),
    )
    .filter((each) => each !== '' && !each.startsWith('#'))
    .map(patternOfLine);
  return (
    patterns.find(
      (pattern) => before === undefined || !new RegExp(pattern).test(before),
    ) ?? patterns[0]
  );
}

/** One docs line as a pattern: any spacing, escaped, a size's number any. */
function patternOfLine(line: string): string {
  // A number with its unit in the docs' line is their example of a size:
  // `buildrunner-2vcpu-ubuntu-2404` is one size, and `buildrunner-4vcpu-…` is
  // the same edit (Buildrunner, 2026-11-08: 2 runs on 4vcpu read not reached).
  // Every other number stays as the docs wrote it (`port: 443`, `ubuntu-2404`,
  // `@v2`), and so do the words, so `ubuntu-latest` doesn't match.
  return line
    .split(/\s+/)
    .map((word) =>
      word
        .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
        .replace(/\d+(?=[a-z])/gi, '\\d+'),
    )
    .join('\\s+');
}

/**
 * The surfaces a documented step can use: its own product's and the
 * company's, never another product's. Two products may both list a `push`,
 * an API host or an SDK, and a step of one is not done by using the other's.
 */
function stepSurfaces(
  snapshot: BrandVaultSnapshot,
  stepId: string,
): SnapshotSurface[] {
  const product = snapshot.products.find(({ capabilities }) =>
    capabilities.some(({ facts }) =>
      (facts.documented_step ?? []).some(({ id }) => id === stepId),
    ),
  );
  return [...snapshot.company.surfaces, ...(product?.surfaces ?? [])];
}

/** A surface's hosts, from its host facts and its base URLs, with their facts. */
function surfaceHosts(
  surface: SnapshotSurface,
): { host: string; path: string; factId: string }[] {
  return [
    ...(surface.facts.host ?? []).map(({ id, value }) => ({
      host: value.host,
      path: value.path ?? '/',
      factId: id,
    })),
    ...(surface.facts.base_url ?? []).flatMap(({ id, value }) => {
      const host = URL.canParse(value.url) ? hostOf(value.url) : null;
      return host === null
        ? []
        : [{ host, path: new URL(value.url).pathname, factId: id }];
    }),
  ];
}

/** The step's API surfaces' hosts on the company's domain, with their facts. */
function apiHosts(
  snapshot: BrandVaultSnapshot,
  stepId: string,
): { host: string; factId: string }[] {
  return stepSurfaces(snapshot, stepId)
    .filter((surface) => surface.kind === 'api')
    .flatMap(surfaceHosts)
    .filter(({ host, path }) => owned(snapshot, host, path))
    .map(({ host, factId }) => ({ host, factId }));
}

/**
 * The surface's facts a match uses -- its host, binary or package -- or none
 * when the match is no use of this surface.
 */
function usedFacts(
  surface: SnapshotSurface,
  match: WorkflowStepMatch,
): string[] {
  switch (match.kind) {
    case 'request':
    case 'browser':
      return surfaceHosts(surface)
        .filter(({ host }) => host === match.host)
        .map(({ factId }) => factId);
    case 'command':
      return (surface.facts.binary ?? [])
        .filter(({ value }) => value.name === match.binary)
        .map(({ id }) => id);
    case 'package_install':
      return (surface.facts.registry_package ?? [])
        .filter(
          ({ value }) =>
            value.registry === match.registry &&
            value.package === match.package,
        )
        .map(({ id }) => id);
    // A documented step is never an MCP call, and a repository's file is
    // no surface of the company's.
    case 'mcp_call':
    case 'repo':
      return [];
  }
}

/**
 * The surfaces a documented step uses: those of its own product and the
 * company that one of its matches touches, each with the facts that say so.
 * Research holds a documented step on its capability, not on a surface, so
 * this is how the workflow's starting state finds the sign-in or auth scheme
 * the step needs: a step that opens a signed-in web app, or calls an API that
 * takes a key, starts on the test account (Greptile, #559). The facts are
 * cited with it, so a host or base URL that changes rebuilds the workflow.
 */
export function documentedSurfaces(
  snapshot: BrandVaultSnapshot,
  fact: { readonly id: string; readonly value: DocumentedStep },
): { readonly surface: SnapshotSurface; readonly from: string[] }[] {
  const matches = documentedMatches(snapshot, fact);
  return stepSurfaces(snapshot, fact.id).flatMap((surface) => {
    const from = [
      ...new Set(matches.flatMap(({ match }) => usedFacts(surface, match))),
    ];
    return from.length === 0 ? [] : [{ surface, from }];
  });
}

function sdkPackages(
  snapshot: BrandVaultSnapshot,
  stepId: string,
): DocumentedMatch[] {
  return stepSurfaces(snapshot, stepId)
    .filter((surface) => surface.kind === 'sdk')
    .flatMap((surface) =>
      (surface.facts.registry_package ?? []).map(({ id, value }) => ({
        surface: 'sdk' as const,
        match: {
          kind: 'package_install' as const,
          registry: value.registry,
          package: value.package,
        },
        from: [id],
      })),
    );
}

/**
 * The docs' command with the binary it runs. A CLI's own docs often write a
 * subcommand without the binary (parcelbox-sh.example's `push <id-or-name> LOCAL`):
 * when the first word is no binary of the company's CLI and the CLI lists
 * `<binary> <that word>` among its commands, the binary goes in front, and
 * that command's fact is what it was read from.
 */
function withBinary(
  snapshot: BrandVaultSnapshot,
  stepId: string,
  words: string[],
): { words: string[]; from: string[] } {
  const clis = stepSurfaces(snapshot, stepId).filter(
    (surface) => surface.kind === 'cli',
  );
  const [first] = words;
  const binaries = clis.flatMap((cli) =>
    (cli.facts.binary ?? []).map(({ value }) => value.name),
  );
  if (first === undefined || binaries.includes(first))
    return { words, from: [] };
  for (const cli of clis) {
    const own = (cli.facts.binary ?? []).map(({ value }) => value.name);
    const listed = (cli.facts.cli_command ?? []).find(({ value }) => {
      const [binary, subcommand] = shellWords(value.command.trim());
      return (
        binary !== undefined && own.includes(binary) && subcommand === first
      );
    });
    if (listed !== undefined) {
      const [binary] = shellWords(listed.value.command.trim());
      if (binary !== undefined)
        return { words: [binary, ...words], from: [listed.id] };
    }
  }
  return { words, from: [] };
}

/**
 * The ways the record can show a documented step. `overlay` is the starting
 * repository's files by path, as the draft gives them: a config edit is
 * checked by a line of the docs' change its file doesn't hold yet. None
 * when there is no draft yet (deciding whether a job can be drafted at all).
 */
export function documentedMatches(
  snapshot: BrandVaultSnapshot,
  fact: { readonly id: string; readonly value: DocumentedStep },
  overlay?: ReadonlyMap<string, string>,
): DocumentedMatch[] {
  const step = fact.value;
  switch (step.kind) {
    case 'api_call': {
      const url = firstUrl(step.action);
      if (url === undefined || !owned(snapshot, url.host, url.pathname))
        return [];
      return [
        {
          surface: 'api',
          match: {
            kind: 'request',
            method: methodOf(step.action),
            host: url.host,
            path: documentedPath(url),
          },
          from: [],
        },
      ];
    }
    case 'cli_command': {
      const { words, from } = withBinary(
        snapshot,
        fact.id,
        commandWords(step.action),
      );
      const [binary, ...args] = words;
      if (binary === undefined) return [];
      return [
        { surface: 'cli', match: { kind: 'command', binary, args }, from },
      ];
    }
    case 'config_edit': {
      const file = configFile(step.surface);
      if (file === undefined) return [];
      const pattern = linePattern(step.action, overlay?.get(file));
      if (pattern === undefined) return [];
      return [
        {
          surface: 'other',
          match: {
            kind: 'repo',
            file,
            check: { kind: 'text_matches', pattern },
          },
          from: [],
        },
      ];
    }
    case 'sdk_call':
      return [
        ...apiHosts(snapshot, fact.id).map(({ host, factId }) => ({
          surface: 'api_via_sdk' as const,
          match: {
            kind: 'request' as const,
            method: '*',
            host,
            path: '/*',
          },
          from: [factId],
        })),
        ...sdkPackages(snapshot, fact.id),
      ];
    case 'ui_action': {
      const url = firstUrl(step.action) ?? firstUrl(step.surface);
      if (url === undefined || !owned(snapshot, url.host, url.pathname))
        return [];
      return [
        {
          surface: 'web_app',
          match: {
            kind: 'browser',
            host: url.host,
            path: documentedPath(url),
            action: '*',
          },
          from: [],
        },
      ];
    }
  }
}
