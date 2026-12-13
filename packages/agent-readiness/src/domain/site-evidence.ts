import type {
  CaptureBundle,
  Observation,
  ReadinessSiteFact,
  ReadinessSiteFactAnswer,
  ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';

import { document, metadata, object } from '../checks/api-auth/metadata.js';
import {
  body,
  entryRefusal,
  mediaType,
  pageFor,
  successful,
  unavailable,
} from '../checks/foundations/http.js';
import { pageFacts } from '../checks/pages/page-facts.js';
import { pricingPage } from '../checks/pages/pricing.js';
import { causeWords } from '../remediation/details.js';
import { EngineInvariantError } from './engine-error.js';

/** Where the evidence shows each code fact, or null when it does not. */
export interface CodeFacts {
  readonly openapi: string | null;
  readonly graphql: string | null;
  readonly mcpServer: string | null;
  readonly mcpApp: string | null;
  /** The site's /pricing page, when it answered: it sells something. */
  readonly pricing: string | null;
}

export type Homepage =
  | {
      readonly readable: true;
      readonly url: string;
      readonly status: number;
      readonly text: string;
      /** The `<title>`'s text; empty without one. */
      readonly title: string;
      readonly links: readonly {
        readonly href: string;
        readonly text: string;
      }[];
    }
  /** Why the questions about the site cannot be asked. */
  | {
      readonly readable: false;
      readonly cause: string;
      /** Agents could not get in, as against a page they read but cannot use. */
      readonly agentsRefused: boolean;
    };

export interface SiteEvidence {
  readonly site: string;
  readonly codeFacts: CodeFacts;
  readonly homepage: Homepage;
}

function answered(o: Observation): boolean {
  return o.kind !== 'browser' && o.state === 'complete' && successful(o);
}

function mcpPayload(o: Observation) {
  return object(o.payload) && object(o.payload.mcp) ? o.payload.mcp : null;
}

/**
 * An MCP server that asked for sign-in: HTTP 401, as the MCP authorization
 * specification has it. A 403 is a refusal (openai.com's challenge page
 * answers every POST with one), not an MCP server.
 */
export function mcpAuthRequired(o: Observation): boolean {
  if (
    mcpPayload(o)?.reasonCode !== 'mcp.public_auth_challenge' ||
    o.response.status !== 401
  )
    return false;
  // A 401 is an MCP server asking for sign-in only when something pointed
  // the scan at it as one, or it challenges for a bearer token as MCP does;
  // a website behind Basic auth refuses every request the same way.
  // Each challenge is saved as its own header; any of them may be Bearer.
  return (
    metadata(o)?.advertised === true ||
    o.response.headers.some(
      (h) =>
        h.name === 'www-authenticate' && /(?:^|,)\s*bearer\b/iu.test(h.value),
    )
  );
}

/**
 * An MCP handshake that answered: with its results, or by asking for
 * sign-in. Exported for the scan kind, which reads the same answers.
 */
export function mcpAnswered(o: Observation): boolean {
  if (metadata(o)?.operation !== 'mcp.runtime') return false;
  const mcp = mcpPayload(o);
  if (!mcp) return false;
  return (
    mcpAuthRequired(o) ||
    (Array.isArray(mcp.results) &&
      mcp.results.some(
        (r) =>
          object(r) &&
          (r.method === 'initialize' || r.method === 'server/discover') &&
          object(r.result),
      ))
  );
}

/** An MCP server that lists MCP App interfaces (`ui://` resources). */
export function mcpAppServed(o: Observation): boolean {
  const mcp = mcpAnswered(o) ? mcpPayload(o) : null;
  if (!mcp || !Array.isArray(mcp.results)) return false;
  return mcp.results.some(
    (r) =>
      object(r) &&
      r.method === 'resources/list' &&
      object(r.result) &&
      Array.isArray(r.result.resources) &&
      r.result.resources.some(
        (item) =>
          object(item) &&
          typeof item.uri === 'string' &&
          item.uri.startsWith('ui://'),
      ),
  );
}

function codeFactsOf(bundle: CaptureBundle): Omit<CodeFacts, 'pricing'> {
  const find = (test: (o: Observation) => boolean) =>
    bundle.observations.find(test)?.finalUrl ?? null;
  return {
    openapi: find((o) => {
      if (metadata(o)?.operation !== 'api.description' || !answered(o))
        return false;
      const root = document(o).value;
      return object(root) && ('openapi' in root || 'swagger' in root);
    }),
    graphql: find((o) => {
      if (metadata(o)?.operation !== 'graphql.introspection' || !answered(o))
        return false;
      const root = document(o).value;
      return object(root) && object(root.data) && object(root.data.__schema);
    }),
    mcpServer: find(mcpAnswered),
    mcpApp: find(mcpAppServed),
  };
}

function homepageOf(bundle: CaptureBundle, website: string): Homepage {
  const plain: CaptureBundle = {
    ...bundle,
    observations: bundle.observations.filter((o) => o.kind !== 'browser'),
  };
  const entry = pageFor(plain, website);
  if (!entry)
    return {
      readable: false,
      cause: 'the scan did not reach the homepage',
      agentsRefused: false,
    };
  const refused = entryRefusal(entry) ?? unavailable(entry);
  if (refused)
    return {
      readable: false,
      cause: `the homepage could not be read because ${causeWords(refused)}`,
      agentsRefused: true,
    };
  if (mediaType(entry) !== 'text/html' || !successful(entry))
    return {
      readable: false,
      cause: `the homepage answered HTTP ${String(entry.response.status)} without a page`,
      agentsRefused: false,
    };
  const { text, links, title } = pageFacts(body(entry), entry.finalUrl);
  if (!text)
    return {
      readable: false,
      cause: 'the homepage shows no text without JavaScript',
      agentsRefused: false,
    };
  return {
    readable: true,
    url: entry.finalUrl,
    status: entry.response.status ?? 0,
    text,
    title,
    links,
  };
}

/** What the evidence says about the site, before any question is asked. */
export function siteEvidence(bundle: CaptureBundle): SiteEvidence {
  const website =
    bundle.surfaces.find((s) => s.kind === 'website') ?? bundle.surfaces[0];
  if (!website)
    throw new EngineInvariantError('a scan has at least one address');
  const homepage = homepageOf(bundle, website.url);
  const origin = new URL(homepage.readable ? homepage.url : website.url).origin;
  return {
    site: new URL(website.url).hostname,
    codeFacts: {
      ...codeFactsOf(bundle),
      pricing: pricingPage(bundle, origin)?.finalUrl ?? null,
    },
    homepage,
  };
}

/**
 * The evidence a model reads for each question, in the measured format: the
 * site, the homepage's status, the facts code found, the homepage's text and
 * its links. Only for a readable homepage.
 */
export function modelInput(
  evidence: SiteEvidence & { homepage: { readable: true } },
): string {
  const { site, codeFacts, homepage } = evidence;
  const found = (url: string | null, what: string) =>
    url ? `${what} at ${url}` : `no ${what} found`;
  return [
    `Site: ${site}`,
    `Homepage: HTTP ${String(homepage.status)} at ${homepage.url}`,
    `Facts checked by code:\n- ${found(codeFacts.openapi, 'OpenAPI description')}\n- ${found(codeFacts.graphql, 'GraphQL endpoint answering introspection')}`,
    `Homepage visible text:\n${homepage.text}`,
    `Homepage links (anchor text -> URL):\n${
      homepage.links.length
        ? homepage.links
            .map((l) => `${l.text || '(no text)'} -> ${l.href}`)
            .join('\n')
        : '(none)'
    }`,
  ].join('\n\n');
}

/** A question's outcome, as the scoring job recorded it. */
export type QuestionAnswer =
  | {
      readonly answered: true;
      readonly answer: string;
      readonly model: string;
      readonly question: string;
    }
  | { readonly answered: false; readonly cause: string };

export interface ModelAnswers {
  readonly api?: QuestionAnswer;
  readonly style?: QuestionAnswer;
  readonly developer?: QuestionAnswer;
  readonly paid?: QuestionAnswer;
}

/**
 * Which questions are left once code has decided what it can. The API style
 * is asked only after the API question (or the evidence) says there is one.
 */
export function questionsToAsk(
  evidence: SiteEvidence,
): readonly ('api' | 'developer' | 'paid')[] {
  if (!evidence.homepage.readable) return [];
  const { openapi, graphql, pricing } = evidence.codeFacts;
  return [
    ...(openapi || graphql ? [] : (['api'] as const)),
    'developer',
    // Prices the scan found decide it: the site sells something.
    ...(pricing ? [] : (['paid'] as const)),
  ];
}

/** Whether to ask the API style, given the API question's outcome. */
export function styleQuestionNeeded(
  evidence: SiteEvidence,
  api: QuestionAnswer | undefined,
): boolean {
  const { openapi, graphql } = evidence.codeFacts;
  if (!evidence.homepage.readable || (openapi && graphql)) return false;
  return openapi || graphql
    ? true
    : api?.answered === true && api.answer === 'yes';
}

const fromEvidence = (
  answer: boolean,
  basis: string,
): ReadinessSiteFactAnswer => ({
  status: 'decided',
  answer,
  source: 'evidence',
  model: null,
  question: null,
  basis,
});

function fromModel(
  outcome: QuestionAnswer | undefined,
  yes: (answer: string) => boolean,
  unasked: { readonly cause: string; readonly agentsRefused: boolean },
): ReadinessSiteFactAnswer {
  if (!outcome) return { status: 'undecided', ...unasked };
  if (!outcome.answered)
    return { status: 'undecided', cause: outcome.cause, agentsRefused: false };
  return {
    status: 'decided',
    answer: yes(outcome.answer),
    source: 'model',
    model: outcome.model,
    question: outcome.question,
    basis: `answered "${outcome.answer}"`,
  };
}

/**
 * The site facts, from what code found and the model's answers. Evidence
 * that something exists wins over a model; a homepage nobody could read
 * leaves the model's facts undecided with its cause. The API style is asked
 * only of a site that offers an API: one that does not has neither style.
 */
export function decideSiteFacts(
  evidence: SiteEvidence,
  answers: ModelAnswers,
): ReadinessSiteFacts {
  const { codeFacts, homepage } = evidence;
  const unread = homepage.readable
    ? { cause: 'the question was not asked', agentsRefused: false }
    : { cause: homepage.cause, agentsRefused: homepage.agentsRefused };
  const found = (url: string | null, what: string) =>
    fromEvidence(url !== null, url ? `${what} at ${url}` : `no ${what} found`);

  const description = codeFacts.openapi ?? codeFacts.graphql;
  const api = description
    ? fromEvidence(true, `an API description at ${description}`)
    : fromModel(answers.api, (a) => a === 'yes', unread);
  const style = (
    url: string | null,
    what: string,
    picks: readonly string[],
  ): ReadinessSiteFactAnswer => {
    if (url) return fromEvidence(true, `${what} at ${url}`);
    if (api.status === 'decided' && !api.answer)
      return { ...api, basis: `no API: ${api.basis}` };
    if (api.status === 'undecided') return api;
    return fromModel(answers.style, (a) => picks.includes(a), unread);
  };

  const facts: Record<ReadinessSiteFact, ReadinessSiteFactAnswer> = {
    api,
    'rest-api': style(codeFacts.openapi, 'an OpenAPI description', [
      'REST',
      'both',
    ]),
    'graphql-api': style(codeFacts.graphql, 'a GraphQL endpoint', [
      'GraphQL',
      'both',
    ]),
    'developer-audience': fromModel(
      answers.developer,
      (a) => a === 'yes',
      unread,
    ),
    'paid-product': codeFacts.pricing
      ? fromEvidence(true, `prices at ${codeFacts.pricing}`)
      : fromModel(answers.paid, (a) => a === 'yes', unread),
    'mcp-server': found(codeFacts.mcpServer, 'MCP server answering'),
    'mcp-app': found(codeFacts.mcpApp, 'MCP App interface'),
    openapi: found(codeFacts.openapi, 'OpenAPI description'),
  };
  return { version: 1, facts };
}
