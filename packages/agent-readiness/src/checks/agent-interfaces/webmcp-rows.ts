import nlp from 'compromise';
import {
  agentReadinessBrowserPayloadSchema,
  type AgentReadinessBrowserPayload,
  type Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import { object } from '../api-auth/metadata.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  warning,
} from '../outcomes.js';
import { websiteOf } from '../site-reads.js';
import { parameterSchema } from './schema.js';

/**
 * Chrome's suggested character budgets for WebMCP tools, from "Set character
 * budgets" in Chrome's WebMCP guidance
 * (https://developer.chrome.com/docs/ai/webmcp/secure-tools): 30 per tool
 * name and parameter name, 500 per tool description, 150 per parameter
 * description.
 */
const NAME_BUDGET = 30;
const TOOL_DESCRIPTION_BUDGET = 500;
const PARAMETER_DESCRIPTION_BUDGET = 150;

type Tool = AgentReadinessBrowserPayload['tools'][number];

/*
 * Whether a word leads as a verb is compromise's call (a maintained English
 * part-of-speech tagger), reading the name as the phrase "to <name>". Its
 * lexicon tags three common tool verbs as nouns only, so they are added
 * through its own plugin API.
 */
nlp.plugin({
  words: { browse: 'Infinitive', compare: 'Infinitive', toggle: 'Infinitive' },
});

/*
 * What a tool's words say it does. No package classifies an action as a
 * read, a write or a consequential act, so these lists are ours. The
 * consequential words are the method's own: purchases, bookings, payments,
 * transfers and deletions, and the catalogue's send and publish.
 */
const READ_VERBS = new Set([
  'get',
  'list',
  'search',
  'find',
  'read',
  'fetch',
  'look',
  'lookup',
  'query',
  'view',
  'show',
  'check',
  'browse',
  'retrieve',
  'describe',
  'count',
  'compare',
  'explore',
  'filter',
  'track',
  'display',
  'scan',
  'preview',
  'see',
]);
const WRITE_VERBS = new Set([
  'add',
  'create',
  'update',
  'set',
  'save',
  'delete',
  'remove',
  'edit',
  'submit',
  'send',
  'post',
  'put',
  'upload',
  'subscribe',
  'unsubscribe',
  'cancel',
  'buy',
  'purchase',
  'pay',
  'book',
  'reserve',
  'place',
  'change',
  'modify',
  'write',
  'publish',
  'transfer',
  'clear',
]);
const CONSEQUENTIAL_WORDS = new Set([
  'buy',
  'purchase',
  'checkout',
  'pay',
  'payment',
  'book',
  'booking',
  'reserve',
  'reservation',
  'transfer',
  'delete',
  'send',
  'publish',
]);
/** Words naming text that people other than the site wrote. */
const OTHERS_TEXT_WORDS = new Set([
  'review',
  'reviews',
  'comment',
  'comments',
  'message',
  'messages',
  'forum',
  'thread',
  'threads',
  'reply',
  'replies',
  'discussion',
  'discussions',
  'testimonial',
  'testimonials',
  'email',
  'emails',
  'inbox',
  'chat',
  'community',
]);

/** A name's words: snake_case, kebab-case, camelCase and dotted names split. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .split(/[\s_.-]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

/** The name's leading verb as compromise reads it, in its base form, or null. */
function leadingVerb(name: string): string | null {
  const phrase = words(name).join(' ');
  if (!phrase) return null;
  const doc = nlp(`to ${phrase}`);
  doc.compute('root');
  const term = doc.terms().eq(1);
  return term.has('#Verb') ? term.text('root') : null;
}

/** The first word of a description, as a verb in its base form, or null. */
function descriptionVerb(description: string): string | null {
  const first = /^\s*([A-Za-z]+)/u.exec(description)?.[1];
  return first ? leadingVerb(first) : null;
}

const readShaped = (t: Tool) => READ_VERBS.has(leadingVerb(t.name) ?? '');
const writeShaped = (t: Tool) =>
  WRITE_VERBS.has(leadingVerb(t.name) ?? '') ||
  WRITE_VERBS.has(descriptionVerb(t.description) ?? '');
const consequentialShaped = (t: Tool) =>
  words(t.name).some((w) => CONSEQUENTIAL_WORDS.has(w));
// A tool that writes a review takes the person's text; it returns none.
const othersTextShaped = (t: Tool) =>
  !WRITE_VERBS.has(leadingVerb(t.name) ?? '') &&
  words(t.name).some((w) => OTHERS_TEXT_WORDS.has(w));

/** snake_case, camelCase or kebab-case; a one-word lower-case name fits all. */
function convention(name: string): 'snake' | 'camel' | 'kebab' | null {
  if (/^[a-z][a-z0-9]*$/u.test(name)) return null;
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u.test(name)) return 'snake';
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/u.test(name)) return 'kebab';
  if (/^[a-z][a-zA-Z0-9]*$/u.test(name)) return 'camel';
  return null;
}

type Read =
  | { readonly done: CheckOutcome }
  | { readonly browser: Observation; readonly tools: readonly Tool[] };

/**
 * The tools the entry page registered, as Chrome's getTools() reported
 * them, or the outcome when there are none to grade. Declarative form tools
 * do not count: the method grades registerTool() tools only.
 */
function webMcpTools(
  id: CatalogId,
  bundle: Parameters<Check>[0]['bundle'],
): Read {
  const entry = entryPage(bundle);
  const address = entry
    ? new URL(entry.requestedUrl).href
    : websiteOf(bundle).url;
  const browser = bundle.observations.find(
    (o) => o.kind === 'browser' && o.requestedUrl === address,
  );
  if (!browser)
    return { done: judged(id, COULDNT_CHECK, 'collection.not_observed', []) };
  const parsed = agentReadinessBrowserPayloadSchema.safeParse(browser.payload);
  if (!parsed.success)
    return {
      done: judged(id, COULDNT_CHECK, 'collection.unreadable', [browser], {
        details: { cause: browser.state },
      }),
    };
  const tools = parsed.data.tools;
  // A page Chrome did not finish reading leaves an empty list, not proof of
  // no tools.
  if (!tools.length && browser.state !== 'complete')
    return {
      done: judged(id, COULDNT_CHECK, 'collection.unreadable', [browser], {
        details: { cause: browser.state },
      }),
    };
  if (!tools.length)
    return {
      done: judged(id, NOT_APPLICABLE, 'webmcp_rows.no_tools', [browser]),
    };
  return { browser, tools };
}

/** The hints, or the outcome for a capture made before hints were kept. */
function hinted(
  id: CatalogId,
  read: { browser: Observation; tools: readonly Tool[] },
) {
  if (read.tools.some((t) => t.annotations === undefined))
    return judged(id, COULDNT_CHECK, 'webmcp_rows.hints_not_recorded', [
      read.browser,
    ]);
  return null;
}

const schemaValidity: Check = ({ bundle }) => {
  const id = 'webmcp-schema-validity';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  const reasons = read.tools.map((t) => ({
    name: t.name,
    reason: parameterSchema(JSON.parse(t.inputSchemaJson)),
  }));
  const invalid = reasons.filter(
    (r) => r.reason === 'agent.invalid_parameter_schema',
  );
  if (invalid.length)
    return judged(id, FAILED, 'webmcp_rows.schemas_invalid', [read.browser], {
      details: {
        invalid: invalid.length,
        tools: read.tools.length,
        names: invalid.map((r) => r.name).join(', '),
      },
    });
  // Too large or nested too deep to walk: the engine cannot vouch for it.
  const unread = reasons.filter((r) => r.reason === 'agent.schema_limit');
  if (unread.length)
    return judged(
      id,
      COULDNT_CHECK,
      'webmcp_rows.schemas_unread',
      [read.browser],
      {
        details: { names: unread.map((r) => r.name).join(', ') },
      },
    );
  return judged(id, PASSED, 'webmcp_rows.schemas_valid', [read.browser], {
    details: { tools: read.tools.length },
  });
};

/** What makes one tool's schema harder to use, or null when nothing does. */
function schemaShortfall(t: Tool): string | null {
  if (!t.description.trim()) return 'no tool description';
  if (t.description.length > TOOL_DESCRIPTION_BUDGET)
    return `tool description over Chrome's ${TOOL_DESCRIPTION_BUDGET}-character guidance`;
  const schema: unknown = JSON.parse(t.inputSchemaJson);
  const properties =
    object(schema) && object(schema.properties) ? schema.properties : {};
  const entries = Object.entries(properties);
  const longName = entries.filter(([k]) => k.length > NAME_BUDGET);
  const [firstLongName] = longName;
  if (firstLongName)
    return `${longName.length} parameter name(s) over Chrome's ${NAME_BUDGET}-character guidance (${firstLongName[0]})`;
  const undescribed = entries.filter(
    ([, v]) =>
      !object(v) || typeof v.description !== 'string' || !v.description.trim(),
  );
  const [firstUndescribed] = undescribed;
  if (firstUndescribed)
    return `${undescribed.length} parameter(s) with no description (${firstUndescribed[0]})`;
  const long = entries.filter(
    ([, v]) =>
      object(v) &&
      typeof v.description === 'string' &&
      v.description.length > PARAMETER_DESCRIPTION_BUDGET,
  );
  const [firstLong] = long;
  if (firstLong)
    return `${long.length} parameter description(s) over Chrome's ${PARAMETER_DESCRIPTION_BUDGET}-character guidance (${firstLong[0]})`;
  return null;
}

const schemaQuality: Check = ({ bundle }) => {
  const id = 'webmcp-schema-quality';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  const short = read.tools.flatMap((t) => {
    const s = schemaShortfall(t);
    return s ? [{ name: t.name, shortfall: s }] : [];
  });
  const [first] = short;
  if (!first)
    return judged(id, PASSED, 'webmcp_rows.schemas_described', [read.browser], {
      details: { tools: read.tools.length },
    });
  return judged(id, warning(0), 'webmcp_rows.schemas_thin', [read.browser], {
    details: {
      thin: short.length,
      tools: read.tools.length,
      name: first.name,
      shortfall: first.shortfall,
    },
  });
};

const stubDetection: Check = ({ bundle }) => {
  const id = 'webmcp-stub-detection';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  // getTools() returns a tool's definition without its execute handler, and
  // the scan does not read the page's scripts for it.
  return judged(id, COULDNT_CHECK, 'webmcp_rows.handlers_not_visible', [
    read.browser,
  ]);
};

const entryPoint: Check = ({ bundle }) => {
  const id = 'webmcp-entry-point';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  // getTools() lists the registry, not the call that filled it, so whether
  // the page used document.modelContext or the navigator.modelContext alias
  // is not in the evidence.
  return judged(id, COULDNT_CHECK, 'webmcp_rows.entry_point_not_visible', [
    read.browser,
  ]);
};

const naming: Check = ({ bundle }) => {
  const id = 'webmcp-naming';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  const names = read.tools.map((t) => t.name);
  const long = names.filter((n) => n.length > NAME_BUDGET);
  const noVerb = names.filter((n) => leadingVerb(n) === null);
  const conventions = new Set(names.map(convention).filter((c) => c !== null));
  if (!long.length && !noVerb.length && conventions.size <= 1)
    return judged(id, PASSED, 'webmcp_rows.names_clear', [read.browser], {
      details: { tools: names.length },
    });
  const problems = [
    long.length
      ? `${long.length} over Chrome's ${NAME_BUDGET}-character guidance (${long[0]})`
      : '',
    noVerb.length
      ? `${noVerb.length} not starting with a verb (${noVerb[0]})`
      : '',
    conventions.size > 1
      ? `${conventions.size} conventions mixed (${[...conventions].join(', ')})`
      : '',
  ].filter(Boolean);
  return judged(id, warning(0), 'webmcp_rows.names_unclear', [read.browser], {
    details: { tools: names.length, problems: problems.join('; ') },
  });
};

const annotationsPresent: Check = ({ bundle }) => {
  const id = 'webmcp-annotations-present';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  const unrecorded = hinted(id, read);
  if (unrecorded) return unrecorded;
  const reads = read.tools.filter(readShaped);
  if (!reads.length)
    return judged(id, NOT_APPLICABLE, 'webmcp_rows.no_read_tools', [
      read.browser,
    ]);
  // readOnlyHint: false is the default; only true says anything.
  const missing = reads.filter((t) => t.annotations?.readOnlyHint !== true);
  if (!missing.length)
    return judged(id, PASSED, 'webmcp_rows.read_hints', [read.browser], {
      details: { reads: reads.length },
    });
  return judged(
    id,
    warning(0),
    'webmcp_rows.read_hints_missing',
    [read.browser],
    {
      details: {
        missing: missing.length,
        reads: reads.length,
        names: missing.map((t) => t.name).join(', '),
      },
    },
  );
};

const annotationMismatch: Check = ({ bundle }) => {
  const id = 'webmcp-annotation-mismatch';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  const unrecorded = hinted(id, read);
  if (unrecorded) return unrecorded;
  const declared = read.tools.filter((t) => t.annotations);
  if (!declared.length)
    return judged(id, NOT_APPLICABLE, 'webmcp_rows.no_hints', [read.browser]);
  // The name or description is the only evidence of what a tool does, so a
  // contradiction warns rather than fails.
  const contradicted = declared.filter(
    (t) => t.annotations?.readOnlyHint === true && writeShaped(t),
  );
  if (!contradicted.length)
    return judged(id, PASSED, 'webmcp_rows.hints_agree', [read.browser], {
      details: { declared: declared.length },
    });
  return judged(
    id,
    warning(0),
    'webmcp_rows.hints_contradicted',
    [read.browser],
    {
      details: {
        contradicted: contradicted.length,
        names: contradicted.map((t) => t.name).join(', '),
      },
    },
  );
};

/** A hint the method expects on tools of one shape: N/A when none have it. */
function expectedHint(
  id: CatalogId,
  shaped: (t: Tool) => boolean,
  hint: 'untrustedContentHint' | 'consequentialHint',
  codes: {
    none:
      'webmcp_rows.no_others_text_tools' | 'webmcp_rows.no_consequential_tools';
    all: 'webmcp_rows.untrusted_hints' | 'webmcp_rows.consequential_hints';
    missing:
      | 'webmcp_rows.untrusted_hints_missing'
      | 'webmcp_rows.consequential_hints_missing';
  },
): Check {
  return ({ bundle }) => {
    const read = webMcpTools(id, bundle);
    if ('done' in read) return read.done;
    const unrecorded = hinted(id, read);
    if (unrecorded) return unrecorded;
    const expected = read.tools.filter(shaped);
    if (!expected.length)
      return judged(id, NOT_APPLICABLE, codes.none, [read.browser]);
    const missing = expected.filter((t) => t.annotations?.[hint] !== true);
    if (!missing.length)
      return judged(id, PASSED, codes.all, [read.browser], {
        details: { expected: expected.length },
      });
    // The name is the only evidence, so this warns rather than fails.
    return judged(id, warning(0), codes.missing, [read.browser], {
      details: {
        missing: missing.length,
        expected: expected.length,
        names: missing.map((t) => t.name).join(', '),
      },
    });
  };
}

const coverage: Check = ({ bundle }) => {
  const id = 'webmcp-coverage';
  const read = webMcpTools(id, bundle);
  if ('done' in read) return read.done;
  // The method holds the tools to the core flow of the site's category; the
  // engine does not classify a site's category.
  return judged(id, COULDNT_CHECK, 'webmcp_rows.category_unknown', [
    read.browser,
  ]);
};

export const webmcpRowChecks: Partial<Record<CatalogId, Check>> = {
  'webmcp-schema-validity': schemaValidity,
  'webmcp-schema-quality': schemaQuality,
  'webmcp-stub-detection': stubDetection,
  'webmcp-entry-point': entryPoint,
  'webmcp-naming': naming,
  'webmcp-annotations-present': annotationsPresent,
  'webmcp-annotation-mismatch': annotationMismatch,
  'webmcp-untrusted-content-hint': expectedHint(
    'webmcp-untrusted-content-hint',
    othersTextShaped,
    'untrustedContentHint',
    {
      none: 'webmcp_rows.no_others_text_tools',
      all: 'webmcp_rows.untrusted_hints',
      missing: 'webmcp_rows.untrusted_hints_missing',
    },
  ),
  'webmcp-consequential-hint': expectedHint(
    'webmcp-consequential-hint',
    consequentialShaped,
    'consequentialHint',
    {
      none: 'webmcp_rows.no_consequential_tools',
      all: 'webmcp_rows.consequential_hints',
      missing: 'webmcp_rows.consequential_hints_missing',
    },
  ),
  'webmcp-coverage': coverage,
};
