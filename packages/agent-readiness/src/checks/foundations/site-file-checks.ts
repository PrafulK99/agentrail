import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import {
  COULDNT_CHECK,
  FAILED,
  PASSED,
  entryPage,
  judged,
  readablePages,
  unanswered,
  warning,
} from '../outcomes.js';
import { scaledWarning } from '../pages/scaled.js';
import { SANDBOX_PATHS, madeUpRead, websiteOf } from '../site-reads.js';
import { parseDocument } from './document-structure.js';
import {
  answeredDownload,
  crawledAsPage,
  fileFor,
  body,
  mediaType,
  soft404Similarity,
  successful,
  unavailable,
} from './http.js';
import { parseMarkdown } from './markdown.js';
import { parseRobots, robotsAllows } from './robots.js';
import { inspectSitemap, sitemapObservationUrls } from './sitemap.js';

/** An llms.txt longer than this is a document, not a navigation index. */
export const LLMS_INDEX_CHARACTERS = 30_000;
/** Agents cut an llms.txt at this length, so links past it are never read. */
export const LLMS_TRUNCATION_CHARACTERS = 100_000;
/** An llms.txt shorter than this is a placeholder. */
const LLMS_FORMAT_MINIMUM_CHARACTERS = 100;
/** The non-empty lines a navigation index needs. */
const LLMS_MINIMUM_LINES = 5;

const TRAINING = ['gptbot', 'claudebot'] as const;
const SEARCH = ['oai-searchbot', 'claude-searchbot', 'perplexitybot'] as const;
const USER_AGENTS = ['chatgpt-user', 'claude-user', 'perplexity-user'] as const;

/** Where the entry page landed: robots.txt, llms.txt and the rest are read there. */
export function landedOrigin(bundle: CaptureBundle): string {
  return new URL(entryPage(bundle)?.finalUrl ?? websiteOf(bundle).url).origin;
}

/**
 * The file at the landed origin: asked for there, or reached there by a
 * redirect from the address the scan asked for first (a.com/robots.txt to
 * www.a.com/robots.txt, which the collector does not ask for again).
 */
export function rootFile(
  bundle: CaptureBundle,
  path: string,
): Observation | undefined {
  return rootObservation(bundle, landedOrigin(bundle) + path);
}

export type Robots =
  | {
      readonly kind: 'rules';
      readonly file: Observation;
      readonly policy: ReturnType<typeof parseRobots>;
    }
  /** RFC 9309: no file, an HTML page or any 4xx states no rules. */
  | { readonly kind: 'none'; readonly file: Observation | undefined }
  /** A server error or no answer: agents can't get in. */
  | {
      readonly kind: 'unreachable';
      readonly file: Observation;
      readonly cause: string;
    }
  | {
      readonly kind: 'unread';
      readonly file: Observation;
      readonly cause: string;
    };

export function robotsOf(bundle: CaptureBundle): Robots {
  const file = rootFile(bundle, '/robots.txt');
  if (!file || file.state === 'missing') return { kind: 'none', file };
  const status = file.response.status ?? 0;
  if (file.state === 'complete' && status >= 400 && status < 500)
    return { kind: 'none', file };
  const cause = unavailable(file);
  if (cause || status >= 500)
    return {
      kind: 'unreachable',
      file,
      cause: cause ?? `access.http_${String(status)}`,
    };
  if (!successful(file))
    return { kind: 'unread', file, cause: 'robots.http_failure' };
  const text = body(file);
  if (parseDocument(text, file.finalUrl).html) return { kind: 'none', file };
  const policy = parseRobots(text);
  if (!policy.complete)
    return { kind: 'unread', file, cause: 'robots.parser_limit' };
  return { kind: 'rules', file, policy };
}

/**
 * The usage preferences (`Content-Signal`) robots.txt declares for one agent:
 * the lines in the groups naming it, or in the `*` groups when none does, and
 * any line before the first group. 'conflict' when they disagree, which the
 * method calls unverified. Content Signals' path prefixes are not read: every
 * declaration applies to the whole site here.
 */
export function contentSignalsFor(
  text: string,
  token: string,
): ReadonlyMap<string, 'yes' | 'no'> | 'conflict' {
  const groups: { agents: string[]; signals: string[] }[] = [];
  const global: string[] = [];
  let current: { agents: string[]; signals: string[] } | null = null;
  let collectingAgents = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/#.*$/u, '').trim();
    const agent = /^user-agent\s*:\s*(\S+)/iu.exec(line)?.[1];
    if (agent) {
      if (!current || !collectingAgents) {
        current = { agents: [], signals: [] };
        groups.push(current);
      }
      current.agents.push(agent.toLowerCase());
      collectingAgents = true;
      continue;
    }
    if (!line) continue;
    collectingAgents = false;
    const signal = /^content-signal\s*:\s*(.*)$/iu.exec(line)?.[1];
    if (signal !== undefined) (current?.signals ?? global).push(signal);
  }
  const named = groups.filter((g) => g.agents.includes(token.toLowerCase()));
  const applicable = [
    ...global,
    ...(named.length
      ? named
      : groups.filter((g) => g.agents.includes('*'))
    ).flatMap((g) => g.signals),
  ];
  const values = new Map<string, 'yes' | 'no'>();
  for (const declaration of applicable)
    for (const item of declaration.split(',')) {
      const m = /^\s*([a-z][a-z-]*)\s*=\s*(yes|no)\s*$/iu.exec(item);
      if (!m?.[1] || !m[2]) continue;
      const name = m[1].toLowerCase(),
        value = m[2].toLowerCase() as 'yes' | 'no';
      if (values.has(name) && values.get(name) !== value) return 'conflict';
      values.set(name, value);
    }
  return values;
}

/**
 * The method's sample for the AI search policy: the homepage and up to five
 * other public pages on the same site, as its rule reads it.
 */
function policyPaths(bundle: CaptureBundle): string[] {
  const origin = landedOrigin(bundle);
  const home = new URL(entryPage(bundle)?.finalUrl ?? websiteOf(bundle).url)
    .pathname;
  const others = readablePages(bundle)
    .map((o) => new URL(o.finalUrl))
    .filter((url) => url.origin === origin)
    .map((url) => url.pathname + url.search)
    .filter((path, i, all) => path !== home && all.indexOf(path) === i);
  return [home, ...others.slice(0, 5)];
}

type Restrictions =
  | {
      readonly kind: 'judged';
      readonly restricted: string[];
      readonly total: number;
      readonly shown?: Record<string, string>;
    }
  | { readonly kind: 'unverified'; readonly cause: string };

function robotsCheck(
  id: CatalogId,
  judge: (
    bundle: CaptureBundle,
    robots: Robots & { kind: 'rules' },
  ) => Restrictions,
  /** What an HTML page answering for robots.txt scores, by the method's rule. */
  html: 'half' | 'unverified',
): Check {
  return ({ bundle }) => {
    const robots = robotsOf(bundle);
    if (robots.kind === 'unreachable') {
      // A server error means crawlers treat the whole site as blocked; a
      // timeout or refused connection is a fetch error, unverified.
      const status = robots.file.response.status ?? 0;
      return status >= 500
        ? judged(id, FAILED, 'access.cant_get_in', [robots.file], {
            details: { cause: robots.cause },
          })
        : judged(id, COULDNT_CHECK, 'collection.unreadable', [robots.file], {
            details: { cause: robots.cause },
          });
    }
    if (robots.kind === 'unread')
      return judged(id, COULDNT_CHECK, 'collection.unreadable', [robots.file], {
        details: { cause: robots.cause },
      });
    if (robots.kind === 'none') {
      const file = robots.file;
      if (file && successful(file))
        return html === 'half'
          ? judged(id, scaledWarning(id, 1, 2), 'robots.html', [file])
          : judged(id, COULDNT_CHECK, 'collection.unreadable', [file], {
              details: { cause: 'robots.html' },
            });
      return judged(
        id,
        PASSED,
        'robots.no_rules',
        file ? [file] : [],
        file ? {} : unanswered(bundle, '/robots.txt'),
      );
    }
    const result = judge(bundle, robots);
    if (result.kind === 'unverified')
      return judged(id, COULDNT_CHECK, 'collection.unreadable', [robots.file], {
        details: { cause: result.cause },
      });
    const { restricted, total } = result;
    const details = {
      restricted: restricted.join(', '),
      checked: total,
      ...result.shown,
    };
    if (!restricted.length)
      return judged(id, PASSED, 'robots.allowed', [robots.file], { details });
    return judged(
      id,
      restricted.length === total ? FAILED : scaledWarning(id, 1, 2),
      restricted.length === total
        ? 'robots.all_restricted'
        : 'robots.some_restricted',
      [robots.file],
      { details },
    );
  };
}

/**
 * The method's robots-ai-policy-quality: each AI search crawler on each
 * sampled page, a crawl block or an applicable `search=no` a restriction.
 * The training crawlers are shown, never scored, and `ai-train=no` never
 * counts against.
 */
export const robotsAiPolicyQuality = robotsCheck(
  'robots-ai-policy-quality',
  (bundle, robots) => {
    const paths = policyPaths(bundle);
    const text = body(robots.file);
    const restricted = new Set<string>();
    let pairs = 0;
    for (const token of SEARCH) {
      const signals = contentSignalsFor(text, token);
      if (signals === 'conflict')
        return { kind: 'unverified', cause: 'content_signals.conflict' };
      for (const path of paths) {
        pairs++;
        const allows = robotsAllows(robots.policy, token, path);
        if (allows === null)
          return { kind: 'unverified', cause: 'robots.parser_limit' };
        if (!allows || signals.get('search') === 'no')
          restricted.add(`${token} ${path}`);
      }
    }
    const trainingBlocked = TRAINING.filter(
      (token) => robotsAllows(robots.policy, token, paths[0] ?? '/') === false,
    );
    return {
      kind: 'judged',
      restricted: [...restricted],
      total: pairs,
      shown: { training: trainingBlocked.join(', ') || 'none' },
    };
  },
  'half',
);

/**
 * The method's robots-agent-user-policy: each user-triggered agent at the
 * homepage; one blocked, or an applicable `ai-input=no`, is partial credit.
 */
export const robotsAgentUserPolicy = robotsCheck(
  'robots-agent-user-policy',
  (bundle, robots) => {
    const path = new URL(entryPage(bundle)?.finalUrl ?? websiteOf(bundle).url)
      .pathname;
    const text = body(robots.file);
    const restricted: string[] = [];
    let inputRefused = false;
    for (const token of USER_AGENTS) {
      const signals = contentSignalsFor(text, token);
      if (signals === 'conflict')
        return { kind: 'unverified', cause: 'content_signals.conflict' };
      const allows = robotsAllows(robots.policy, token, path);
      if (allows === null)
        return { kind: 'unverified', cause: 'robots.parser_limit' };
      if (!allows) restricted.push(token);
      else if (signals.get('ai-input') === 'no') inputRefused = true;
    }
    // An applicable ai-input=no is partial credit, never zero: it counts as
    // one more restriction among one more thing checked.
    return inputRefused && restricted.length < USER_AGENTS.length
      ? {
          kind: 'judged',
          restricted: [...restricted, 'ai-input=no'],
          total: USER_AGENTS.length + 1,
        }
      : { kind: 'judged', restricted, total: USER_AGENTS.length };
  },
  'unverified',
);

/** Every sitemap the scan read and could parse, with what it lists. */
function sitemapsOf(bundle: CaptureBundle) {
  // Each sitemap judged on the read made as an agent (`fileFor`), never the
  // crawl's page read of the same address.
  return [...sitemapObservationUrls(bundle)]
    .flatMap((url) => {
      const o = fileFor(bundle, url);
      return o && o.state === 'complete' && successful(o) ? [o] : [];
    })
    .map((o) => ({
      o,
      parsed: inspectSitemap(o, bundle, { sameHostOnly: false }),
    }))
    .filter(({ parsed }) => parsed.state === 'complete');
}

/** Where a sitemap is published: robots.txt's Sitemap lines and /sitemap.xml. */
function sitemapPlaces(
  bundle: CaptureBundle,
  robots: ReturnType<typeof robotsOf>,
): string[] {
  return [
    ...(robots.kind === 'rules' ? robots.policy.sitemaps : []),
    landedOrigin(bundle) + '/sitemap.xml',
  ];
}

/** The scan's answer for an address, asked for there or redirected to it. */
function rootObservation(
  bundle: CaptureBundle,
  url: string,
): Observation | undefined {
  // The read the file was asked for by name, at the address or redirected
  // to it, before any page read of the same address a link led to (which a
  // site can answer differently), and never one the crawl skipped as a
  // download.
  const plain = bundle.observations.filter(
    (o) => o.kind === 'http' && !answeredDownload(o),
  );
  const at = (reads: readonly Observation[]) =>
    reads.find((o) => o.requestedUrl === url) ??
    reads.find((o) => o.finalUrl === url);
  return (
    at(plain.filter((o) => !crawledAsPage(o))) ??
    at(plain.filter(crawledAsPage))
  );
}

/**
 * Two answers that are the same page to an agent: the same bytes, the same
 * visible text (an app shell that differs only in its script nonces),
 * or text the soft-404 heuristic calls the same.
 */
function samePage(a: Observation, b: Observation): boolean {
  const text = (o: Observation) =>
    mediaType(o) === 'text/html'
      ? parseDocument(body(o), o.finalUrl).text
      : body(o);
  return (
    body(a) === body(b) ||
    text(a) === text(b) ||
    soft404Similarity(text(a), text(b))
  );
}

export const sandboxEnvironment: Check = ({ bundle }) => {
  const reads = SANDBOX_PATHS.map((path) => rootFile(bundle, path));
  // A site that answers an address that does not exist with a page (a soft
  // 404) answers every address: that page is no sandbox.
  const madeUp = madeUpRead(bundle);
  const shell = madeUp && successful(madeUp) ? madeUp : null;
  const found = reads.find(
    (o) => o !== undefined && successful(o) && !(shell && samePage(o, shell)),
  );
  if (found)
    return judged('sandbox-environment', PASSED, 'sandbox.found', [found], {
      details: { url: found.requestedUrl },
    });
  // An address the scan could not read may hold one: only every address
  // answering without one is a failure.
  for (const [i, path] of SANDBOX_PATHS.entries()) {
    const o = reads[i];
    const cause = unavailable(o);
    if (cause === null) continue;
    return o
      ? judged(
          'sandbox-environment',
          COULDNT_CHECK,
          'collection.unreadable',
          [o],
          {
            details: { cause },
          },
        )
      : judged(
          'sandbox-environment',
          COULDNT_CHECK,
          'collection.not_observed',
          [],
          unanswered(bundle, path),
        );
  }
  return judged(
    'sandbox-environment',
    FAILED,
    'sandbox.none',
    reads.filter((o) => o !== undefined),
  );
};

export const sitemap: Check = ({ bundle }) => {
  const robots = robotsOf(bundle);
  if (robots.kind === 'unreachable')
    return judged('sitemap', FAILED, 'access.cant_get_in', [robots.file], {
      details: { cause: robots.cause },
    });
  const found = sitemapsOf(bundle)[0];
  if (!found) {
    // A sitemap the scan did not read, or could not, may exist: only every
    // place one is published answering without one is a failure.
    const unread = sitemapPlaces(bundle, robots)
      .map((url) => ({ url, cause: unavailable(rootObservation(bundle, url)) }))
      .find(({ cause }) => cause !== null);
    if (unread) {
      const o = rootObservation(bundle, unread.url);
      return judged(
        'sitemap',
        COULDNT_CHECK,
        o ? 'collection.unreadable' : 'collection.not_observed',
        o ? [o] : [],
        o
          ? { details: { cause: unread.cause ?? '' } }
          : unanswered(bundle, new URL(unread.url).pathname),
      );
    }
    return judged(
      'sitemap',
      FAILED,
      'sitemap.none',
      robots.file ? [robots.file] : [],
      robots.file ? {} : unanswered(bundle, '/sitemap.xml'),
    );
  }
  return judged('sitemap', PASSED, 'sitemap.found', [found.o], {
    details: {
      url: found.o.finalUrl,
      kind: found.parsed.kind,
      entries: found.parsed.locations.length,
    },
  });
};

/**
 * The site's llms.txt as text, when the scan read it whole as a file (not a
 * web page answering at that address); null otherwise.
 */
/**
 * The site's llms.txt as a check outside this file reads it: its text, none
 * (missing, a 404, an error status or an HTML page), or why it could not be
 * read (never asked for, a timeout, a refusal, a server error).
 */
export function llmsTxtRead(bundle: CaptureBundle):
  | { readonly kind: 'text'; readonly file: Observation; readonly text: string }
  | { readonly kind: 'none'; readonly file: Observation }
  | {
      readonly kind: 'unread';
      readonly file: Observation | undefined;
      readonly cause: string;
    } {
  const file = rootFile(bundle, '/llms.txt');
  const cause = unavailable(file);
  if (!file || cause)
    return { kind: 'unread', file, cause: cause ?? 'collection.not_observed' };
  if (
    file.state === 'missing' ||
    !successful(file) ||
    parseDocument(body(file), file.finalUrl).htmlDocument
  )
    return { kind: 'none', file };
  return { kind: 'text', file, text: body(file) };
}

export const llmsTxtFormatting: Check = ({ bundle }) => {
  const file = rootFile(bundle, '/llms.txt');
  if (!file)
    return judged(
      'llms-txt-formatting',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/llms.txt'),
    );
  if (file.state === 'missing' || (file.response.status ?? 0) === 404)
    return judged('llms-txt-formatting', FAILED, 'llms.none', [file]);
  const cause = unavailable(file);
  if (cause)
    return judged(
      'llms-txt-formatting',
      COULDNT_CHECK,
      'collection.unreadable',
      [file],
      {
        details: { cause },
      },
    );
  if (
    !successful(file) ||
    parseDocument(body(file), file.finalUrl).htmlDocument
  )
    return judged('llms-txt-formatting', FAILED, 'llms.not_a_file', [file]);
  const text = body(file);
  const parsed = parseMarkdown(text);
  const heading = /^\s*#\s+\S/.test(text);
  const lines = text.split(/\r?\n/).filter((line) => line.trim()).length;
  const details = {
    characters: text.length,
    lines,
    links: parsed.links.length,
  };
  if (
    !heading ||
    !parsed.links.length ||
    lines < LLMS_MINIMUM_LINES ||
    text.length < LLMS_FORMAT_MINIMUM_CHARACTERS
  )
    return judged('llms-txt-formatting', FAILED, 'llms.unformatted', [file], {
      details,
    });
  if (text.length > LLMS_TRUNCATION_CHARACTERS)
    return judged('llms-txt-formatting', FAILED, 'llms.truncated', [file], {
      details,
    });
  return judged(
    'llms-txt-formatting',
    text.length > LLMS_INDEX_CHARACTERS ? warning(1) : PASSED,
    text.length > LLMS_INDEX_CHARACTERS ? 'llms.too_long' : 'llms.formatted',
    [file],
    { details },
  );
};
