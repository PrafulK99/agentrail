import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { metadata } from '../api-auth/metadata.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  unanswered,
  warning,
} from '../outcomes.js';
import { markdownAsk } from '../site-reads.js';
import { parseDocument } from './document-structure.js';
import {
  body,
  failureReason,
  mediaType,
  answeredDownload,
  fileFor,
  pageFor,
  soft404Similarity,
  successful,
  unavailable,
} from './http.js';
import { parseMarkdown } from './markdown.js';
import { landedOrigin, rootFile } from './site-file-checks.js';

/** llms.txt needs this much real content; a heading alone earns nothing. */
export const LLMS_MINIMUM_CHARACTERS = 100;
/** Two section-level llms.txt files earn the bonus; one is not yet modular. */
export const MODULAR_LLMS_SECTIONS = 2;
/**
 * The root Markdown files an agent arriving cold may try, as the method reads
 * them (its markdown-negotiation result names these nine).
 */
export const ROOT_MARKDOWN = [
  '/llms.md',
  '/auth.md',
  '/agents.md',
  '/developers.md',
  '/api.md',
  '/index.md',
  '/skill.md',
  '/agent.md',
  '/developer.md',
] as const;
/** The section llms.txt files the method tries on every site. */
export const SECTION_LLMS = [
  '/docs/llms.txt',
  '/api/llms.txt',
  '/developers/llms.txt',
  '/guides/llms.txt',
  '/reference/llms.txt',
] as const;

/** A file that answered with text, not a web page. */
function textFile(o: Observation): boolean {
  return successful(o) && !parseDocument(body(o), o.finalUrl).htmlDocument;
}

/**
 * Markdown a site serves: a successful answer typed text/markdown, or plain
 * text that opens with a heading or frontmatter and is not a web page.
 */
export function servesMarkdown(o: Observation): boolean {
  // A Markdown file served as a download (an attachment) answered with a
  // success typed text/markdown: that is the fact this needs, body or not.
  if (answeredDownload(o)) return mediaType(o) === 'text/markdown';
  if (!successful(o)) return false;
  const type = mediaType(o);
  if (type === 'text/markdown') return true;
  return (
    type === 'text/plain' &&
    textFile(o) &&
    /^\s*(?:#\s|---\r?\n)/u.test(body(o))
  );
}

/** What the scan read at a root path, by the outcome a check reports. */
type FileRead =
  | { readonly kind: 'found'; readonly file: Observation }
  | { readonly kind: 'missing'; readonly file: Observation }
  | { readonly kind: 'unobserved'; readonly file: undefined }
  | { readonly kind: 'unread'; readonly file: Observation; cause: string };

function readFile(bundle: CaptureBundle, path: string): FileRead {
  const file = rootFile(bundle, path);
  if (!file) return { kind: 'unobserved', file };
  if (
    file.state === 'missing' ||
    [404, 410].includes(file.response.status ?? 0)
  )
    return { kind: 'missing', file };
  const cause = unavailable(file);
  if (cause) return { kind: 'unread', file, cause };
  return { kind: 'found', file };
}

/**
 * The method's llms-txt-exists: a file at /llms.txt, the root where the
 * spec puts it, with 100 characters or more; one served only at
 * /.well-known/llms.txt earns nothing. Only an HTML page answering at the
 * address is not the file; the content type does not matter.
 */
export const llmsTxtExists: Check = ({ bundle }) => {
  const read = readFile(bundle, '/llms.txt');
  if (read.kind === 'unobserved')
    return judged(
      'llms-txt-exists',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/llms.txt'),
    );
  if (read.kind === 'unread')
    return judged(
      'llms-txt-exists',
      COULDNT_CHECK,
      'collection.unreadable',
      [read.file],
      { details: { cause: read.cause } },
    );
  if (read.kind === 'missing' || !successful(read.file))
    return judged('llms-txt-exists', FAILED, 'llms.none', [read.file]);
  const file = read.file;
  if (!textFile(file))
    return judged('llms-txt-exists', FAILED, 'llms.not_a_file', [file]);
  const characters = body(file).trim().length;
  if (characters < LLMS_MINIMUM_CHARACTERS)
    return judged('llms-txt-exists', FAILED, 'llms.placeholder', [file], {
      details: { characters },
    });
  return judged('llms-txt-exists', PASSED, 'llms.found', [file], {
    details: { url: file.finalUrl, characters },
  });
};

/** The root llms.txt the scan read whole, when there is one. */
function rootLlms(bundle: CaptureBundle): Observation | null {
  const read = readFile(bundle, '/llms.txt');
  return read.kind === 'found' && textFile(read.file) ? read.file : null;
}

export const llmsTxtLinksResolve: Check = ({ bundle }) => {
  const llms = rootLlms(bundle);
  if (!llms)
    return judged(
      'llms-txt-links-resolve',
      NOT_APPLICABLE,
      'llms_links.no_llms',
      [],
    );
  const entry = entryPage(bundle);
  const home =
    entry && successful(entry)
      ? parseDocument(body(entry), entry.finalUrl)
      : null;
  const targets = [
    ...new Set(
      parseMarkdown(body(llms))
        .links.filter((link) => URL.canParse(link, llms.finalUrl))
        .map((link) => new URL(link, llms.finalUrl))
        // A mailto: or tel: link is no page the scan could have read.
        .filter((url) => ['http:', 'https:'].includes(url.protocol))
        .map((url) => url.href),
    ),
  ];
  const read = targets
    .map((url) => pageFor(bundle, url))
    .filter(
      (o): o is Observation =>
        o !== undefined &&
        (o.state === 'complete' ||
          o.state === 'missing' ||
          o.state === 'error' ||
          answeredDownload(o)),
    );
  if (!read.length)
    return judged(
      'llms-txt-links-resolve',
      COULDNT_CHECK,
      'collection.not_observed',
      [llms],
    );
  // A link that led to a download answered with a success: it resolves, and
  // with no body read there is no page to compare. A link that answers with
  // the homepage shell is not real content.
  const broken = read.filter(
    (o) =>
      !answeredDownload(o) &&
      (!successful(o) ||
        (home !== null &&
          o.finalUrl !== entry?.finalUrl &&
          mediaType(o) === 'text/html' &&
          soft404Similarity(
            parseDocument(body(o), o.finalUrl).text,
            home.text,
          ))),
  );
  const details = {
    links: read.length,
    broken: broken.length,
    url: broken[0]?.requestedUrl ?? '',
  };
  return judged(
    'llms-txt-links-resolve',
    !broken.length
      ? PASSED
      : broken.length === read.length
        ? FAILED
        : warning(1),
    broken.length ? 'llms_links.broken' : 'llms_links.resolve',
    [llms, ...broken.slice(0, 15)],
    { details },
  );
};

const ROOT_LLMS = ['/llms.txt', '/.well-known/llms.txt'];

/**
 * The section a file read as llms.txt indexes, or null. A section is the
 * address asked on the site, wherever it led: example.com/docs/llms.txt
 * can answer from docs.example.com/llms.txt. One that leads back to the
 * site's root llms.txt is that file, not a section's
 * (example.com/in/llms.txt). Each directory's own file is a section
 * (docs, docs/cli).
 */
function llmsSection(o: Observation, origin: string): string | null {
  const url = new URL(o.requestedUrl);
  const landed = new URL(o.finalUrl);
  if (
    url.origin !== origin ||
    !url.pathname.endsWith('/llms.txt') ||
    ROOT_LLMS.includes(url.pathname) ||
    (landed.origin === origin && ROOT_LLMS.includes(landed.pathname))
  )
    return null;
  return url.pathname.slice(1, -'/llms.txt'.length);
}

export const modularLlmsTxt: Check = ({ bundle }) => {
  const origin = landedOrigin(bundle);
  const sections = new Map<string, Observation>();
  for (const o of bundle.observations) {
    if (o.kind !== 'http' || !textFile(o)) continue;
    const section = llmsSection(o, origin);
    if (section !== null && !sections.has(section)) sections.set(section, o);
  }
  const found = [...sections.values()];
  const details = { sections: [...sections.keys()].join(', ') };
  if (!found.length) {
    // Only section indexes the scan asked for and that answered without one
    // say there is none.
    const unread = SECTION_LLMS.map((path) => readFile(bundle, path)).find(
      (read) => read.kind === 'unobserved' || read.kind === 'unread',
    );
    if (unread?.kind === 'unread')
      return judged(
        'modular-llms-txt',
        COULDNT_CHECK,
        'collection.unreadable',
        [unread.file],
        { details: { cause: unread.cause } },
      );
    if (unread)
      return judged(
        'modular-llms-txt',
        COULDNT_CHECK,
        'collection.not_observed',
        [],
        unanswered(bundle, '/docs/llms.txt'),
      );
    return judged(
      'modular-llms-txt',
      FAILED,
      'modular_llms.none',
      [],
      unanswered(bundle, '/docs/llms.txt'),
    );
  }
  return judged(
    'modular-llms-txt',
    found.length >= MODULAR_LLMS_SECTIONS ? PASSED : warning(0),
    found.length >= MODULAR_LLMS_SECTIONS
      ? 'modular_llms.sections'
      : 'modular_llms.one_section',
    found,
    { details },
  );
};

export const nlwebSchemaFeeds: Check = ({ bundle }) => {
  const robots = readFile(bundle, '/robots.txt');
  if (robots.kind === 'unread')
    return judged(
      'nlweb-schema-feeds',
      COULDNT_CHECK,
      'collection.unreadable',
      [robots.file],
      { details: { cause: robots.cause } },
    );
  const targets =
    robots.kind === 'found'
      ? body(robots.file)
          .split(/\r?\n/u)
          .map((line) => /^\s*schemamap\s*:\s*(\S+)/iu.exec(line)?.[1])
          .filter(
            (t): t is string => !!t && URL.canParse(t, robots.file.finalUrl),
          )
          .map((t) => new URL(t, robots.file.finalUrl).href)
      : [];
  if (!targets.length)
    return judged(
      'nlweb-schema-feeds',
      FAILED,
      'schemamap.none',
      robots.file ? [robots.file] : [],
      robots.file ? {} : unanswered(bundle, '/robots.txt'),
    );
  const maps = targets
    .map((url) => fileFor(bundle, url))
    .filter((o): o is Observation => o !== undefined);
  const valid = maps.find(
    (o) =>
      successful(o) &&
      /<schemamap[\s>]/u.test(
        body(o)
          .replace(/<\?xml[^>]*>/u, '')
          .trimStart()
          .slice(0, 200),
      ),
  );
  if (valid)
    return judged('nlweb-schema-feeds', PASSED, 'schemamap.valid', [valid], {
      details: { url: valid.finalUrl },
    });
  if (!maps.length)
    return judged(
      'nlweb-schema-feeds',
      COULDNT_CHECK,
      'collection.not_observed',
      [robots.file as Observation],
    );
  const unread = maps.map((o) => unavailable(o)).find((c) => c !== null);
  if (unread)
    return judged(
      'nlweb-schema-feeds',
      COULDNT_CHECK,
      'collection.unreadable',
      maps,
      {
        details: { cause: unread },
      },
    );
  return judged('nlweb-schema-feeds', FAILED, 'schemamap.invalid', maps, {
    details: { url: maps[0]?.finalUrl ?? '' },
  });
};

/**
 * The method's pricing-md: /pricing.md, then /.well-known/pricing.md. A
 * Markdown file opening with a `#` heading passes; one without that heading
 * is a warning worth 1 point ("start it with a # title").
 */
export const pricingMd: Check = ({ bundle }) => {
  const reads = ['/pricing.md', '/.well-known/pricing.md'].map((path) =>
    readFile(bundle, path),
  );
  const found = reads.flatMap((read) =>
    read.kind === 'found' &&
    successful(read.file) &&
    textFile(read.file) &&
    body(read.file).trim()
      ? [read.file]
      : [],
  );
  const headed = found.find((file) => /^\s*#\s/u.test(body(file)));
  const file = headed ?? found[0];
  if (file)
    return judged(
      'pricing-md',
      headed ? PASSED : warning(1),
      headed ? 'pricing_md.found' : 'pricing_md.no_heading',
      [file],
      {
        details: {
          url: new URL(file.finalUrl).pathname,
          lines: body(file).trim().split(/\r?\n/u).length,
        },
      },
    );
  const unread = reads.find((read) => read.kind === 'unread');
  if (unread?.kind === 'unread')
    return judged(
      'pricing-md',
      COULDNT_CHECK,
      'collection.unreadable',
      [unread.file],
      { details: { cause: unread.cause } },
    );
  if (reads.some((read) => read.kind === 'unobserved'))
    return judged(
      'pricing-md',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/pricing.md'),
    );
  const page = reads.find(
    (read) => read.kind === 'found' && successful(read.file),
  );
  if (page?.file)
    return judged(
      'pricing-md',
      FAILED,
      'pricing_md.not_markdown',
      [page.file],
      {
        details: { type: mediaType(page.file) || 'none' },
      },
    );
  return judged(
    'pricing-md',
    FAILED,
    'pricing_md.none',
    reads.flatMap((read) => (read.file ? [read.file] : [])),
  );
};

/**
 * The Markdown the site serves an agent that asks for it: the homepage asked
 * for Markdown, and the root Markdown files the scan read.
 */
function servedMarkdown(bundle: CaptureBundle): Observation[] {
  const origin = landedOrigin(bundle);
  const docs: Observation[] = [];
  const ask = markdownAsk(bundle);
  if (ask && servesMarkdown(ask)) docs.push(ask);
  for (const path of ROOT_MARKDOWN) {
    const url = origin + path;
    const file = bundle.observations.find(
      (o) =>
        (o.kind === 'http' ||
          (o.kind === 'protocol' && metadata(o) !== null)) &&
        o.requestedUrl === url,
    );
    if (file && servesMarkdown(file)) docs.push(file);
  }
  return docs;
}

/** The fields frontmatter needs: a title, and one of these. */
const FRONTMATTER_EXTRAS = ['description', 'canonical', 'last-updated'];

/** A YAML frontmatter block at the top of a Markdown file; its fields are group 1. */
export const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

function frontmatter(
  o: Observation,
): { title: boolean; extra: boolean } | null {
  const block = FRONTMATTER.exec(body(o));
  if (!block) return null;
  const keys = new Set(
    (block[1] ?? '')
      .split(/\r?\n/u)
      .map((line) => /^([A-Za-z_-]+)\s*:/u.exec(line)?.[1]?.toLowerCase())
      .filter((k): k is string => !!k),
  );
  // A Link: rel="canonical" header fills the canonical slot.
  const canonicalLink = o.response.headers.some(
    (h) => h.name === 'link' && /rel="?canonical"?/iu.test(h.value),
  );
  return {
    title: keys.has('title'),
    extra: canonicalLink || FRONTMATTER_EXTRAS.some((k) => keys.has(k)),
  };
}

export const markdownFrontmatter: Check = ({ bundle }) => {
  const served = servedMarkdown(bundle);
  if (!served.length)
    return judged(
      'markdown-frontmatter',
      NOT_APPLICABLE,
      'frontmatter.no_markdown',
      [],
    );
  // Markdown served as a download is answered, not read: its frontmatter is
  // not in the evidence.
  const docs = served.filter((o) => o.response.text !== null);
  const [unread] = served;
  if (!docs.length && unread)
    return judged(
      'markdown-frontmatter',
      COULDNT_CHECK,
      'collection.unreadable',
      [unread],
      { details: { cause: failureReason(unread) } },
    );
  const complete = docs.find((o) => {
    const fields = frontmatter(o);
    return fields?.title === true && fields.extra;
  });
  if (complete)
    return judged(
      'markdown-frontmatter',
      PASSED,
      'frontmatter.complete',
      [complete],
      {
        details: { url: complete.finalUrl },
      },
    );
  // A title alone is a warning worth nothing; no title or no block fails.
  const titled = docs.find((o) => frontmatter(o)?.title === true);
  const partial = titled ?? docs.find((o) => frontmatter(o) !== null);
  return judged(
    'markdown-frontmatter',
    titled ? warning(0) : FAILED,
    partial ? 'frontmatter.incomplete' : 'frontmatter.none',
    partial ? [partial] : docs,
    {
      details: {
        documents: docs.length,
        url: (partial ?? docs[0])?.finalUrl ?? '',
      },
    },
  );
};

/** Fence lines (``` or ~~~ at column 0, as the method counts them) in a Markdown document. */
function fenceLines(text: string): number {
  return text.split(/\r?\n/u).filter((line) => /^(?:```|~~~)/u.test(line))
    .length;
}

export const codeFenceValidity: Check = ({ bundle }) => {
  const llms = rootLlms(bundle);
  // Only documents held whole: a cut one may close its fence past the cut.
  const docs = [...servedMarkdown(bundle), ...(llms ? [llms] : [])].filter(
    (o) => o.state === 'complete',
  );
  if (!docs.length)
    return judged(
      'code-fence-validity',
      NOT_APPLICABLE,
      'fences.no_markdown',
      [],
    );
  const open = docs.filter((o) => fenceLines(body(o)) % 2 !== 0);
  return judged(
    'code-fence-validity',
    open.length ? warning(0) : PASSED,
    open.length ? 'fences.unclosed' : 'fences.balanced',
    open.length ? open : docs,
    { details: { documents: docs.length, url: open[0]?.finalUrl ?? '' } },
  );
};

export const markdownFileChecks: Partial<Record<CatalogId, Check>> = {
  'llms-txt-exists': llmsTxtExists,
  'llms-txt-links-resolve': llmsTxtLinksResolve,
  'modular-llms-txt': modularLlmsTxt,
  'nlweb-schema-feeds': nlwebSchemaFeeds,
  'pricing-md': pricingMd,
  'markdown-frontmatter': markdownFrontmatter,
  'code-fence-validity': codeFenceValidity,
};
