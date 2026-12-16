import { readFileSync } from 'node:fs';

import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';
import { linkMarker, mintMarker } from '@agentrail/capture-schema';
import { InngestTestEngine, mockCtx } from '@inngest/test';
import { Inngest, StepError } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import {
  createBrandVaultResearchFunction,
  KNOWN_GOOD_FAILED,
  parseTrigger,
  researchRunRowId,
} from '../../../../src/inngest/functions/brand-vaults/research.js';
import { createBrandVaultResearchCancelledFunction } from '../../../../src/inngest/functions/brand-vaults/research-cancelled.js';
import {
  extractionFailure,
  extractionStep,
} from '../../../../src/inngest/functions/brand-vaults/research-questions.js';
import { createBrandVaultResearchProviderFunction } from '../../../../src/inngest/functions/brand-vaults/research-provider.js';
import type {
  Candidate,
  EntityRef,
} from '../../../../src/modules/brand-vaults/research/candidate.js';
import {
  alternativeSites,
  checkAlternatives,
} from '../../../../src/modules/brand-vaults/research/outside.js';
import {
  modelChecked,
  modelCheckedFor,
  readsProvider,
  readsProviderFor,
  unreached,
} from '../../../../src/modules/brand-vaults/research/decider.js';
import type { ListSource } from '../../../../src/modules/brand-vaults/research/lists.js';
import { CONNECTION_COMPLETED } from '../../../../src/modules/integrations/index.js';
import {
  createResearchService,
  importanceOrder,
  pageTextOf,
  RESEARCH_FAILED_CAUSE,
  type ResearchService,
  type RoundDocument,
  type RunStart,
} from '../../../../src/modules/brand-vaults/research/research-service.js';
import {
  createNoopTelemetry,
  type Telemetry,
} from '../../../../src/observability/reporter.js';
import type {
  BrandVaultModel,
  BrandVaultModels,
  BrandVaultQuestion,
  BrandVaultReply,
} from '../../../../src/ports/brand-vault-model.js';
import { ModelProviderError } from '../../../../src/ports/model-client.js';
import {
  spendFor,
  type SpendAttribution,
} from '../../../../src/ports/model-spend.js';
import { PROFILE_OUTPUT_SCHEMA } from '../../../../src/prompts/brand-vaults/profile.js';
import { STEPS_OUTPUT_SCHEMA } from '../../../../src/prompts/brand-vaults/steps.js';
import { VALIDATOR_RETRIES } from '../../../../src/modules/workflows/workflow-drafting.js';

// Mailer's first fill and refreshes, with every database, storage and
// provider call answered here: the function's own decisions are what is
// under test. The provider answers are mocked steps; the list questions
// reach a model that answers by which question it is asked.
const SCOPE = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const COMPANY = { name: 'Mailer', domain: 'mailer.test' };
const HOME_SHA = 'a'.repeat(64);
const LLMS_SHA = 'b'.repeat(64);

const homepage: RoundDocument = {
  source: 'public',
  url: 'https://mailer.test/',
  finalUrl: 'https://mailer.test/',
  kind: 'homepage',
  status: 'read',
  sha256: HOME_SHA,
  captureId: '019a0000-0000-7000-8000-0000000000c1',
};
const llms: RoundDocument = {
  source: 'public',
  url: 'https://mailer.test/llms.txt',
  finalUrl: 'https://mailer.test/llms.txt',
  kind: 'change_file',
  status: 'read',
  sha256: LLMS_SHA,
  captureId: '019a0000-0000-7000-8000-0000000000c2',
};
const postboxDocs: RoundDocument = {
  source: 'public',
  url: 'https://mailer.test/vs/postbox',
  finalUrl: 'https://mailer.test/vs/postbox',
  kind: 'cited',
  status: 'read',
  sha256: 'c'.repeat(64),
  captureId: '019a0000-0000-7000-8000-0000000000c3',
};

/** Mailer's two products the profile answer lists, and six jobs' pages each. */
const PRODUCTS = ['Emails', 'Broadcasts'] as const;
const JOBS_PER_PRODUCT = 6;

/** One docs page of a product's job, as Mailer's llms.txt lists it. */
function jobPage(product: string, index: number): RoundDocument {
  const url = `https://mailer.test/docs/${product.toLowerCase()}-${String(index)}.md`;
  return {
    source: 'public',
    url,
    finalUrl: url,
    kind: 'page',
    status: 'read',
    sha256: `${product.toLowerCase()}${String(index)}`.padEnd(64, '0'),
    captureId: '019a0000-0000-7000-8000-0000000000c4',
  };
}

const jobPages = PRODUCTS.flatMap((product) =>
  Array.from({ length: JOBS_PER_PRODUCT }, (_, index) =>
    jobPage(product, index),
  ),
);

/** Each document's text as the list questions quote it. */
const TEXT: Readonly<Record<string, string>> = {
  [homepage.url]: 'Mailer\nEmail for developers\nEmails · Broadcasts',
  [llms.url]: [
    '# Mailer',
    ...jobPages.map(
      ({ url }, index) => `- [Guide ${String(index)}](${url}): a guide`,
    ),
  ].join('\n'),
  ...Object.fromEntries(
    jobPages.map(({ url }) => [url, 'Run `npx mailer send` to send.']),
  ),
  // Emails' own page, where a test gives the line one.
  'https://mailer.test/docs/emails.md': '# Emails\nSend an email with the API.',
};

/** A document as `listSources` hands it to a list question. */
function listSource(document: RoundDocument, label: string): ListSource {
  return {
    url: document.url,
    finalUrl: document.finalUrl,
    label,
    text: TEXT[document.url] ?? '',
    source: {
      kind: 'capture',
      captureId: document.source === 'public' ? (document.captureId ?? '') : '',
      url: document.url,
      origin: 'model',
      excerpt: null,
    },
  };
}

const companyName: Candidate = {
  entity: { kind: 'company', key: 'mailer.test' },
  attribute: 'name',
  value: { text: 'Mailer' },
  link: null,
  source: {
    kind: 'capture',
    captureId: '019a0000-0000-7000-8000-0000000000c1',
    url: homepage.url,
    origin: 'page',
    excerpt: null,
  },
};

/** The candidate the profile question finds on the homepage. */
const productName: Candidate = {
  entity: { kind: 'product', key: 'mailer' },
  attribute: 'name',
  value: { text: 'Mailer' },
  link: null,
  source: {
    kind: 'capture',
    captureId: '019a0000-0000-7000-8000-0000000000c1',
    url: homepage.url,
    origin: 'model',
    excerpt: { text: 'Mailer', located: true },
  },
};

function start(
  trigger: 'first_fill' | 'weekly' | 'change' | 'admin',
  previousHashes?: Readonly<Record<string, string>>,
): RunStart {
  return {
    runId: '019a0000-0000-7000-8000-0000000000d1',
    company: COMPANY,
    websiteUrl: 'https://mailer.test/',
    seed:
      trigger === 'change'
        ? [{ url: llms.url, kind: 'change_file' }]
        : [{ url: homepage.url, kind: 'homepage' }],
    previousHashes:
      previousHashes ?? (trigger === 'change' ? { [llms.url]: LLMS_SHA } : {}),
    newestFullRunReadUrls: [],
    followedPages: [],
  };
}

interface Seen {
  decided: Parameters<ResearchService['decide']>[1][];
  published: number;
  ended: number;
  /** How often the stored products were read in place of the profile question. */
  storedProducts: number;
}

/**
 * The real service's pure stages, with its database and storage stages
 * answered as Mailer's run would find them.
 */
function research(
  trigger: 'first_fill' | 'weekly' | 'change' | 'admin',
  options: {
    publish: 'published' | 'unchanged';
    seed: RoundDocument[];
    /** The newest full run's hashes, where a refresh compares its pages (R9). */
    previousHashes?: Readonly<Record<string, string>>;
    /** The bytes the stored facts were drawn from, where a list stage may stand on them (R9). */
    answered?: Awaited<ReturnType<ResearchService['answeredSources']>>;
    /** Mailer's CLI release, probed and ended by the sweep unclaimed: no help output. */
    unclaimedProbe?: boolean;
    /** Mailer's new CLI release, whose probe ended with this `--help` output. */
    helpOutput?: RoundDocument;
    /** Each question's newest recorded answer, by question: the pages it read (R9). */
    newest?: Readonly<Record<string, { url: string; sha256: string }[]>>;
    /** The pages the newest job lister answer that listed each job cited for it, by job. */
    listed?: Readonly<Record<string, string[]>>;
    /** More URLs round 1 finds beside the llms.txt, from the seed. */
    alsoFound?: readonly RoundDocument[];
    /**
     * Pages whose bytes moved since the stored read named only by the
     * markers the edge planted in them.
     */
    sameText?: readonly { url: string; storedSha256: string }[];
    /** The names DNS resolves; none unless a test names some. */
    resolving?: readonly string[];
  },
): { service: ResearchService; seen: Seen } {
  const real = createResearchService({
    database: {} as DatabaseRuntime['db'],
    store: {} as BlobStore,
    findGithubInstallation: () => Promise.resolve(undefined),
    wikidata: { companyItems: () => Promise.resolve(null) },
    addresses: {
      addressesOf: (host) =>
        Promise.resolve(
          options.resolving?.includes(host) === true ? ['192.0.2.10'] : [],
        ),
    },
  });
  const seen: Seen = { decided: [], published: 0, ended: 0, storedProducts: 0 };
  const service: ResearchService = {
    ...real,
    isLive: () => Promise.resolve(true),
    begin: () =>
      Promise.resolve({
        kind: 'started',
        start: start(trigger, options.previousHashes),
      }),
    // No document here names a CLI with an install command: nothing to
    // probe, unless the test probes Mailer's CLI.
    requestProbes: () =>
      Promise.resolve(
        options.unclaimedProbe === true
          ? [
              {
                cli: 'mailer',
                version: '2.27.1',
                installCommand: 'npm i -g mailer-cli@2.27.1',
              },
            ]
          : options.helpOutput === undefined
            ? []
            : [
                {
                  cli: 'mailer',
                  version: '2.28.0',
                  installCommand: 'npm i -g mailer-cli@2.28.0',
                },
              ],
      ),
    readProbes: () =>
      Promise.resolve(
        options.helpOutput === undefined
          ? {
              unclaimed: [
                {
                  id: '019a0000-0000-7000-8000-0000000000f1',
                  install_command: 'npm i -g mailer-cli@2.27.1',
                },
              ],
              unended: [],
              documents: [],
            }
          : { unclaimed: [], unended: [], documents: [options.helpOutput] },
      ),
    pageText: () => Promise.resolve('Usage: mailer [command]'),
    // Every asked URL read within the last day: reused, so no wait.
    requestCaptures: (_scope, urls) =>
      Promise.resolve({
        kind: 'reused_all',
        reused: options.seed.filter((document) =>
          urls.some(({ url }) => url === document.url),
        ),
      }),
    // Round 1 finds Mailer's llms.txt linked from its homepage.
    discover: (_scope, input) =>
      Promise.resolve(
        input.documents.some(({ kind }) => kind === 'homepage')
          ? [
              { url: llms.url, kind: 'llms_txt' as const },
              ...(options.alsoFound ?? []).map(({ url, kind }) => ({
                url,
                kind,
              })),
            ]
          : [],
      ),
    read: (_scope, input) =>
      Promise.resolve({
        candidates: input.documents.length > 0 ? [companyName] : [],
        packages: [],
        urls: [],
        namedInOwnDocs: [],
        // A `--help` output is asked the help question.
        extractions: input.documents.flatMap((document) =>
          document.kind === 'cli_help' && document.sha256 !== null
            ? [
                {
                  point: 'cli-command' as const,
                  sha256: document.sha256,
                  document,
                },
              ]
            : [],
        ),
        checked: [],
      }),
    // No refused wording page and no outside page read in these runs: the
    // checker's step answers in the tests that ask outside questions.
    readWordingCopies: () => Promise.resolve([]),
    outsidePages: () => Promise.resolve(new Map()),
    storedLines: () => Promise.resolve([]),
    // Reads each document's bytes from storage: Mailer's texts here.
    listSources: (_scope, picked) =>
      Promise.resolve(
        picked.map(({ document, label }) => listSource(document, label)),
      ),
    // Mailer's llms.txt lists no product as one page of its own.
    sectionFiles: (_scope, input) =>
      Promise.resolve(input.products.map(({ key }) => ({ key, url: null }))),
    // Mailer's homepage HTML names its own links: read as fetched.
    needsRendering: () => Promise.resolve(false),
    storedProducts: () => {
      seen.storedProducts += 1;
      return Promise.resolve([]);
    },
    storedJobs: () => Promise.resolve([]),
    storedJob: () => Promise.resolve(null),
    // Nothing stored of any line's understanding.
    storedUnderstanding: () =>
      Promise.resolve({ category: null, audiences: [], situations: [] }),
    // Mailer's homepage has no `<nav>` links here.
    menuPages: () => Promise.resolve([]),
    answeredSources: () => Promise.resolve(options.answered ?? []),
    // Reads each page's stored and current bytes from storage, without
    // markers: only these read the same.
    unchangedPages: (_scope, pages) =>
      Promise.resolve(
        pages.flatMap(({ document, storedSha256 }) =>
          options.sameText?.some(
            (same) =>
              same.url === document.url && same.storedSha256 === storedSha256,
          ) === true
            ? [document.url]
            : [],
        ),
      ),
    answeredQuestions: (_scope, questions) =>
      Promise.resolve(
        new Map(
          Object.entries(options.newest ?? {}).filter(([question]) =>
            questions.includes(question),
          ),
        ),
      ),
    listedJobPages: (_scope, jobKeys) =>
      Promise.resolve(
        new Map(
          Object.entries(options.listed ?? {}).filter(([jobKey]) =>
            jobKeys.includes(jobKey),
          ),
        ),
      ),
    // Nothing stored to resolve the run's names against.
    resolveQuestions: () => Promise.resolve({ sameAs: [], questions: [] }),
    // Reads the homepage's JSON-LD from storage, then Wikidata: no item.
    readWikidata: () => Promise.resolve([]),
    verifyCompetitors: () =>
      Promise.resolve({
        domains: ['postbox.test'],
        homepageNames: [{ domain: 'postbox.test', names: ['PostBox'] }],
        redirectHosts: [],
        rekeyed: [],
      }),
    decide: (_scope, input) => {
      seen.decided.push(input);
      return Promise.resolve();
    },
    publish: () => {
      seen.published += 1;
      return Promise.resolve(
        options.publish === 'published'
          ? {
              kind: 'published',
              versionId: '019a0000-0000-7000-8000-0000000000e1',
            }
          : { kind: 'unchanged' },
      );
    },
    endRun: () => {
      seen.ended += 1;
      return Promise.resolve();
    },
  };
  return { service, seen };
}

/** One model for every question, where a test tells questions apart itself. */
function everyQuestion(model: BrandVaultModel): BrandVaultModels {
  const role = {
    model,
    modelId: 'claude-haiku-5-5',
    layout: 'documents_first' as const,
  };
  return {
    profile: model,
    siteReader: role,
    jobLister: role,
    steps: model,
    resolve: model,
    extraction: model,
  };
}

/** The model's reply with this answer. */
function replyWith(answer: unknown): BrandVaultReply {
  return {
    finished: true,
    stopReason: 'end_turn',
    text: JSON.stringify(answer),
    model: 'claude-haiku-5-5',
    requestId: null,
    usage: null,
  };
}

/** Which list question a model question is, by the answer schema it sends. */
function questionOf(
  question: BrandVaultQuestion,
): 'profile' | 'site reader' | 'job lister' | 'steps' | 'other' {
  if (question.schema === PROFILE_OUTPUT_SCHEMA) return 'profile';
  // The site reader's and job lister's schemas are built per question, from
  // its lines and the ids it gave.
  const properties = question.schema.properties;
  if (typeof properties === 'object' && properties !== null) {
    if ('categories' in properties) return 'site reader';
    if ('jobs' in properties) return 'job lister';
  }
  if (question.schema === STEPS_OUTPUT_SCHEMA) return 'steps';
  return 'other';
}

/** A question's whole prompt: its system and user messages, in either layout. */
function promptOf(question: BrandVaultQuestion): string {
  return `${question.system}\n${question.user}`;
}

/** The id a question gave the document at this address. */
function documentId(prompt: string, url: string): string {
  const id = prompt
    .split(`" source="${url}"`)[0]
    ?.match(/<document id="(d\d+)$/u)?.[1];
  if (id === undefined) throw new Error(`no document ${url} in the prompt`);
  return id;
}

/** The question's own part of a prompt: after the examples' tags of this name. */
function questionPart(prompt: string, tag: string): string {
  return prompt.slice(prompt.lastIndexOf(`<${tag}>`));
}

/** A line's name as a question lists it: `Emails: "Emails"` or `Emails`. */
function lineName(listed: string): string {
  return listed.split(': "')[0] ?? listed;
}

/** The homepage's sentence every understanding row quotes. */
const HOME_QUOTE = 'Email for developers';

/**
 * A site reader's answer over Mailer's homepage: for each line it lists, a
 * category and one situation, each quoting the homepage by its id.
 */
function siteReaderAnswer(question: BrandVaultQuestion) {
  const prompt = promptOf(question);
  const part = questionPart(prompt, 'lines');
  const lines = part
    .slice('<lines>\n'.length, part.indexOf('\n</lines>'))
    .split('\n')
    .map((entry) => lineName(entry.replace(/^- /u, '')));
  const document = documentId(prompt, homepage.url);
  return {
    categories: lines.map((line) => ({
      document,
      quote: HOME_QUOTE,
      line,
      category: 'email API',
      need: 'send email from an application',
    })),
    audiences: [],
    situations: lines.map((line) => ({
      document,
      quote: HOME_QUOTE,
      line,
      situation: `${line.toLowerCase()} from our application never arrive`,
      wants: 'email that arrives',
    })),
  };
}

/** The line a job lister's question is about. */
function listerLine(question: BrandVaultQuestion): string {
  const part = questionPart(promptOf(question), 'line');
  return lineName(part.slice('<line>'.length, part.indexOf('</line>')));
}

/**
 * A job lister's answer: six jobs of its line, each quoting the homepage and
 * citing that line's docs pages, which the llms.txt links.
 */
function jobListerAnswer(question: BrandVaultQuestion) {
  const prompt = promptOf(question);
  const line = listerLine(question);
  const part = questionPart(prompt, 'line');
  const document = documentId(prompt, homepage.url);
  return {
    jobs: Array.from({ length: JOBS_PER_PRODUCT }, (_, index) => ({
      document,
      quote: HOME_QUOTE,
      name: `${line} job ${String(index)}`,
      importance: index < 2 ? 4 : index < 4 ? 3 : 2,
      ...(part.includes('<surfaces>') ? { surfaces: [] } : {}),
      ...(part.includes('<situations>') ? { serves: 's1' } : {}),
      needs_first: null,
      pages: [jobPage(line, index).url],
    })),
  };
}

/** A profile answer naming the company, with these products from the homepage. */
function profileAnswer(products: readonly string[]) {
  return {
    company: {
      name: 'Mailer',
      aliases: [],
      source_url: homepage.url,
      excerpt: 'Mailer',
    },
    products: products.map((name) => ({
      name,
      source_url: homepage.url,
      excerpt: name,
      surfaces: [],
    })),
    plans: [],
    claims: [],
    competitors: [],
  };
}

const NO_STEPS = {
  steps: [],
  key_variable: null,
  key_location: null,
  access_steps: [],
};

/** A model question asked, by its kind, model and prompt. */
interface Asked {
  readonly question: string;
  readonly model: string;
  readonly user: string;
  /** The question's own output ceiling; undefined where it takes the adapter's. */
  readonly maxTokens: number | undefined;
}

/**
 * The distinct questions asked: the test engine replays the function once
 * per step, and a test-run `step.ai.wrap` calls the model on every replay.
 */
function distinct(asked: readonly Asked[]): Asked[] {
  return [
    ...new Map(
      asked.map((entry) => [`${entry.question}\n${entry.user}`, entry]),
    ).values(),
  ];
}

/**
 * A model that answers each list question as Mailer's pages would: the
 * profile with `products`, the site reader with a category and a situation
 * for each line, each line's job lister with six jobs citing that line's
 * pages, each steps question with no steps. Every question asked is
 * recorded in `asked`, by its kind, model and prompt.
 */
function listModel(
  products: readonly string[],
  asked: Asked[] = [],
): BrandVaultModel {
  return {
    provider: 'anthropic',
    ask: (question) => {
      const which = questionOf(question);
      asked.push({
        question: which,
        model: question.model,
        user: question.user,
        maxTokens: question.maxTokens,
      });
      if (which === 'profile')
        return Promise.resolve(replyWith(profileAnswer(products)));
      if (which === 'site reader')
        return Promise.resolve(replyWith(siteReaderAnswer(question)));
      if (which === 'job lister')
        return Promise.resolve(replyWith(jobListerAnswer(question)));
      return Promise.resolve(replyWith(NO_STEPS));
    },
  };
}

function engine(
  service: ResearchService,
  options: {
    reply?: BrandVaultReply;
    /** Each `waitForEvent`'s outcome, where a test waits. */
    waitForEvent?: (id: string) => null;
    /** Called with the Inngest run id of each execution. */
    onRunId?: (runId: string) => void;
    /** A `step.run` whose retries ran out, where a test needs one. */
    exhaustedStep?: string;
    /** The model, where a test's questions answer differently. */
    model?: BrandVaultModel;
    /** A question's own adapter, in place of `model` for that question. */
    questionModels?: Partial<BrandVaultModels>;
    /** Where the run reports, where a test reads what it reported. */
    telemetry?: Telemetry;
    /** Who reads capture requests; the worker unless a test says sandbox. */
    capturePath?: 'worker' | 'sandbox';
    /** Each unit of work the run asked its models for, where a test reads it. */
    spentFor?: SpendAttribution[];
  } = {},
) {
  const {
    reply,
    waitForEvent,
    onRunId,
    exhaustedStep,
    model: givenModel,
  } = options;
  const inngest = new Inngest({
    id: 'brand-vault-test',
    logger: pino({ enabled: false }),
  });
  const telemetry = options.telemetry ?? createNoopTelemetry();
  const providerFunction = createBrandVaultResearchProviderFunction(inngest, {
    telemetry,
  });
  const model =
    givenModel ??
    (reply === undefined
      ? listModel([])
      : { provider: 'anthropic' as const, ask: () => Promise.resolve(reply) });
  return new InngestTestEngine({
    transformCtx: (raw) => {
      onRunId?.(raw.runId);
      const exhausted = stepExhausted(
        alternativesExhausted(raw),
        exhaustedStep,
      );
      // A test that hands in its model runs each question's step itself.
      const ctx =
        givenModel === undefined ? exhausted : aiWrapExhausts(exhausted);
      if (waitForEvent === undefined) return ctx;
      // A mocked wait's event fails Inngest's own validation in the test
      // engine, so the wait itself is answered here.
      const wait = vi.fn((id: string) => Promise.resolve(waitForEvent(id)));
      return {
        ...ctx,
        step: {
          ...ctx.step,
          waitForEvent: wait as unknown as typeof ctx.step.waitForEvent,
        },
      };
    },
    function: createBrandVaultResearchFunction(inngest, {
      research: service,
      providerFunction,
      modelsFor: (spend) => {
        options.spentFor?.push(spend);
        return { ...everyQuestion(model), ...options.questionModels };
      },
      alternativesProcessor: 'pro',
      telemetry,
      capturePath: options.capturePath ?? 'worker',
    }),
  });
}

/**
 * The function's `onFailure` handler as a function of its own, triggered by
 * Inngest's failure event (the test engine does not run failure handlers),
 * or the function that ends a cancelled run.
 */
function failureEngine(
  service: ResearchService,
  ended: 'failed' | 'cancelled',
) {
  const inngest = new Inngest({
    id: 'brand-vault-test',
    logger: pino({ enabled: false }),
  });
  const telemetry = createNoopTelemetry();
  const research = createBrandVaultResearchFunction(inngest, {
    research: service,
    providerFunction: createBrandVaultResearchProviderFunction(inngest, {
      telemetry,
    }),
    modelsFor: () => everyQuestion(listModel([])),
    alternativesProcessor: 'pro',
    telemetry,
    capturePath: 'worker',
  });
  if (ended === 'cancelled')
    return new InngestTestEngine({
      function: createBrandVaultResearchCancelledFunction(inngest, {
        research: service,
        researchFunction: research,
      }),
    });
  const { onFailure } = research.opts;
  if (onFailure === undefined) throw new Error('no failure handler');
  return new InngestTestEngine({
    function: inngest.createFunction(
      {
        id: 'brand-vault-research-failure',
        triggers: [{ event: 'inngest/function.failed' }],
      },
      onFailure,
    ),
  });
}

/**
 * The Mailer Broadcasts line's alternatives child run failed for good: its
 * retries ran out, so the parent's `step.invoke` rejects with Inngest's
 * StepError. @inngest/test resolves a
 * throwing step mock with undefined instead, so that one invoke is made to
 * reject the way Inngest rejects it.
 */
type TestContext = ReturnType<typeof mockCtx>;

function alternativesExhausted(raw: TestContext): TestContext {
  const ctx = mockCtx(raw);
  const invoke = ctx.step.invoke;
  return {
    ...ctx,
    step: {
      ...ctx.step,
      invoke: vi.fn((...args: Parameters<typeof invoke>) =>
        args[0] === 'alternatives:mailer-broadcasts'
          ? Promise.reject(
              new StepError('alternatives:mailer-broadcasts', {
                name: 'BrandResearchError',
                message: 'Parallel answered 503 after every retry',
              }),
            )
          : invoke(...args),
      ) as typeof invoke,
    },
  };
}

/**
 * The step `id` failed for good: its retries ran out, so `step.run` rejects
 * with Inngest's StepError, as Inngest does once a step's error is final.
 * @inngest/test resolves a throwing step mock instead, so the rejection is
 * made here.
 */
function stepExhausted(ctx: TestContext, id: string | undefined): TestContext {
  if (id === undefined) return ctx;
  const run = ctx.step.run;
  return {
    ...ctx,
    step: {
      ...ctx.step,
      run: vi.fn((...args: Parameters<typeof run>) =>
        args[0] === id
          ? Promise.reject(
              new StepError(id, {
                name: 'Error',
                message: `${id} failed after every retry`,
              }),
            )
          : run(...args),
      ) as typeof run,
    },
  };
}

/**
 * A model question whose step throws every time: once Inngest's retries run
 * out, `step.ai.wrap` rejects with a StepError carrying the error's name
 * and message. @inngest/test does not retry, so the wrap is answered here
 * the way the last retry ends.
 */
function aiWrapExhausts(ctx: TestContext): TestContext {
  return {
    ...ctx,
    step: {
      ...ctx.step,
      ai: {
        ...ctx.step.ai,
        // The test engine ends the run on a step that throws, so the step's
        // function is called here and its error handed back as the StepError
        // the last retry ends with.
        wrap: vi.fn(
          async (id: string, run: (input: never) => unknown, input: never) => {
            try {
              return await run(input);
            } catch (error: unknown) {
              if (!(error instanceof Error)) throw error;
              throw new StepError(id, {
                name: error.name,
                message: error.message,
              });
            }
          },
        ) as unknown as typeof ctx.step.ai.wrap,
      },
    },
  };
}

const MAILER_LINE: EntityRef = { kind: 'product', key: 'mailer' };
const alternativesQuestion = (key: string, name: string) => ({
  stepId: `alternatives:${key}`,
  line: { kind: 'product' as const, key },
  question: {
    company: COMPANY,
    line: { key, name, description: null, category: null, need: null },
    situations: [],
    otherLines: [],
    namedProduct: null,
    lines: [],
    processor: 'core' as const,
  },
});
const OUTSIDE_QUESTIONS = {
  alternatives: [
    alternativesQuestion('mailer', 'Mailer'),
    alternativesQuestion('mailer-broadcasts', 'Mailer Broadcasts'),
  ],
  wordings: [],
  namingQueries: [],
};
const POSTBOX_ANSWER = (url: string) => ({
  kind: 'answered',
  values: [
    {
      name: 'PostBox',
      domain: 'postbox.test',
      page: null,
      why: 'Email API',
      line: null,
      sources: [{ url, excerpts: ['Mailer and PostBox both send email'] }],
      confidence: 'medium',
    },
  ],
});
const POSTBOX_SOURCE = {
  kind: 'research',
  captureId: 'c-postbox-docs',
  url: 'https://docs.postbox.test/',
  provider: 'parallel',
  confidence: 'medium',
  excerpt: { text: 'Mailer and PostBox both send email', located: true },
} as const;
const POSTBOX_KEPT = {
  candidates: [
    {
      entity: { kind: 'competitor', key: 'postbox.test' },
      attribute: 'name',
      value: { text: 'PostBox' },
      link: null,
      source: POSTBOX_SOURCE,
    },
    {
      entity: { kind: 'competitor', key: 'postbox.test' },
      attribute: 'competes_with',
      value: { why: 'Email API' },
      link: MAILER_LINE,
      source: POSTBOX_SOURCE,
    },
  ],
  checked: [],
  dropped: [],
};

// A fresh list per run: the test engine adds each run's own step results to it.
const providerSteps = () => [
  // The announcements are Inngest's to send; here they are recorded only.
  { id: 'send-published', handler: () => ({ ids: ['01JBRANDVAULT'] }) },
  { id: 'send-ended', handler: () => ({ ids: ['01JBRANDVAULTEND'] }) },
  { id: 'send-setup-finished', handler: () => ({ ids: ['01JSETUPDONE'] }) },
  {
    id: 'send-attempts-requested',
    handler: () => ({ ids: ['01JATTEMPTSREQUESTED'] }),
  },
  // Two lines' alternatives questions (the profile here lists none, so the
  // questions are the step's recorded answer): Mailer Broadcasts' child run
  // failed for good (its retries ran out); Mailer's answers, citing a page
  // that was read, and the checker kept PostBox.
  { id: 'outside-questions', handler: () => OUTSIDE_QUESTIONS },
  {
    id: 'alternatives:mailer',
    handler: () => POSTBOX_ANSWER(postboxDocs.url),
  },
  { id: 'check-outside', handler: () => POSTBOX_KEPT },
  // The profile question found the product's name on the homepage and
  // listed no product to ask jobs of.
  {
    id: 'profile',
    handler: () => ({
      kind: 'answered',
      candidates: [productName],
      products: [],
    }),
  },
];

/** The steps with the profile question's answer left to the model. */
const modelSteps = () => providerSteps().filter(({ id }) => id !== 'profile');

function sentNames(ctx: {
  step: { sendEvent: { mock: { calls: unknown[][] } } };
}) {
  return ctx.step.sendEvent.mock.calls.map(
    (call) => (call[1] as { name: string }).name,
  );
}

describe('brand-vault-research', () => {
  // Fails if someone discards earlier stages when one line's question
  // fails: its failure must leave the read, the profile and the other line's
  // alternatives in the decision. Also fails if someone lets a failed child
  // run fail the parent: the run still publishes and announces the version
  // (outside research LLD F6). And fails if someone withholds the failed
  // question's reads key: that line's stored alternatives would be retired.
  it('keeps every other stage and publishes when one line’s question fails', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });

    const { result, ctx } = await engine(service).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'published' });
    const decided = seen.decided[0];
    expect(decided).toBeDefined();
    const kinds = decided?.candidates.map(
      (candidate) =>
        `${candidate.source.kind}:${candidate.attribute}:${JSON.stringify(candidate.value)}`,
    );
    expect(kinds).toEqual(
      expect.arrayContaining([
        'capture:name:{"text":"Mailer"}',
        'research:name:{"text":"PostBox"}',
        'research:competes_with:{"why":"Email API"}',
      ]),
    );
    expect(
      decided?.candidates.some(
        (candidate) =>
          candidate.source.kind === 'capture' &&
          candidate.source.origin === 'model',
      ),
    ).toBe(true);
    // The homepage and each competitor's homepage names decide which name
    // wins (decided 2026-11-07). Fails if someone stops handing them over.
    expect(decided?.homepageUrls).toEqual([homepage.url, homepage.finalUrl]);
    expect(decided?.competitorHomepageNames).toEqual([
      { domain: 'postbox.test', names: ['PostBox'] },
    ]);
    expect(decided?.reads).toEqual(
      expect.arrayContaining([
        readsProviderFor('parallel', 'competitor:competes_with', {
          kind: 'product',
          key: 'mailer-broadcasts',
        }),
      ]),
    );
    expect(seen.published).toBe(1);
    expect(sentNames(ctx as never)).toEqual([
      'brand-vault/version.published',
      'brand-vault/research.ended',
      'brand-vault/attempts.requested',
    ]);
    expect(seen.ended).toBe(1);
  });

  // Fails if someone takes a provider's answer in as it came: its citation
  // of a page the edge marked for the provider's own read would be captured
  // at the marked address, which our collector sends back.
  it("captures a provider's cited page without the marker the edge planted in its link", async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });
    const requested: string[] = [];
    const recording: ResearchService = {
      ...service,
      requestCaptures: (scope, urls, runTrigger) => {
        requested.push(...urls.map(({ url }) => url));
        return service.requestCaptures(scope, urls, runTrigger);
      },
    };
    const marker = mintMarker(Uint8Array.from([9, 1, 8, 2, 7, 3, 6, 4]));
    const marked = `${postboxDocs.url}?h=${linkMarker(marker, 0)}`;
    const steps = providerSteps().map((entry) =>
      entry.id === 'alternatives:mailer'
        ? { ...entry, handler: () => POSTBOX_ANSWER(marked) }
        : entry,
    );

    const { error } = await engine(recording).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps,
    });

    expect(error).toBeUndefined();
    expect(requested).toContain(postboxDocs.url);
    expect(requested.filter((url) => url.includes(marker))).toEqual([]);
    expect(seen.decided).toHaveLength(1);
  });

  // Fails if someone stops asking for an alternative's maker page with the
  // homepages, or decides on the competitor under the key it had before
  // verification renamed it: its facts would sit on a competitor no
  // verified domain names, and be dropped (outside research edge case 10).
  it("captures an alternative's maker page and decides it under the key verification gave", async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });
    const page = 'https://postbox.test/en-us/solutions/email-api';
    const renamed = 'postbox.test/en-us/solutions/email-api';
    const requested: { url: string; kind: string }[] = [];
    const verifying: ResearchService = {
      ...service,
      requestCaptures: (scope, urls, runTrigger) => {
        requested.push(...urls);
        return service.requestCaptures(scope, urls, runTrigger);
      },
      verifyCompetitors: () =>
        Promise.resolve({
          domains: [renamed],
          homepageNames: [{ domain: renamed, names: ['PostBox'] }],
          redirectHosts: [],
          rekeyed: [['postbox.test', renamed]],
        }),
    };
    const answer = POSTBOX_ANSWER(postboxDocs.url);
    const steps = providerSteps().map((entry) =>
      entry.id === 'alternatives:mailer'
        ? {
            ...entry,
            handler: () => ({
              ...answer,
              values: answer.values.map((value) => ({ ...value, page })),
            }),
          }
        : entry,
    );

    const { error } = await engine(verifying).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps,
    });

    expect(error).toBeUndefined();
    expect(requested).toContainEqual({ url: page, kind: 'competitor_page' });
    const competitors = (seen.decided[0]?.candidates ?? []).filter(
      ({ entity }) => entity.kind === 'competitor',
    );
    expect(competitors.map(({ entity }) => entity.key)).toEqual([
      renamed,
      renamed,
    ]);
  });

  // Fails if someone publishes on a refresh where nothing changed: an equal
  // snapshot is no version, so nothing is announced (HLD §5.7).
  it('announces nothing when a refresh changed nothing', async () => {
    const { service, seen } = research('weekly', {
      publish: 'unchanged',
      seed: [homepage, postboxDocs],
    });

    const { result, ctx } = await engine(service).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'unchanged' });
    expect(seen.published).toBe(1);
    // No version, and still discovery is asked for what is due (LLD §4.2).
    expect(sentNames(ctx as never)).toEqual([
      'brand-vault/research.ended',
      'brand-vault/attempts.requested',
    ]);
  });

  // Fails if someone sends the setup email only with a published version: an
  // Admin's Research again that changed nothing publishes none, so generation
  // never runs to send it (the user, 2026-11-07). Keyed by the run, so a
  // retried send can't email twice.
  it('emails once, keyed by the run, when a Research again changed nothing', async () => {
    const { service } = research('admin', {
      publish: 'unchanged',
      seed: [homepage, postboxDocs],
    });

    const { result, ctx } = await engine(service).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'admin' },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'unchanged' });
    const sent = (
      ctx as never as {
        step: { sendEvent: { mock: { calls: unknown[][] } } };
      }
    ).step.sendEvent.mock.calls.map((call) => call[1]);
    expect(sent).toEqual([
      {
        id: 'onboarding-setup-finished:run:019a0000-0000-7000-8000-0000000000d1',
        name: 'onboarding/setup.finished',
        data: { schemaVersion: 1, ...SCOPE },
      },
      expect.objectContaining({ name: 'brand-vault/research.ended' }),
      {
        name: 'brand-vault/attempts.requested',
        data: {
          schemaVersion: 1,
          ...SCOPE,
          // An Admin run is a refresh: its discovery only signs in. Fails if
          // someone makes it look like the first research again, which may
          // make an account (2026-11-30).
          reason: 'refresh',
          scope: { kind: 'everything_due' },
        },
      },
    ]);
  });

  // Fails if someone asks the list questions on a change run whose hashes
  // didn't change: the daily check's run reads the change files and ends there
  // (LLD §7).
  it('ends a change run early when no change file moved', async () => {
    const { service, seen } = research('change', {
      publish: 'published',
      seed: [llms],
    });

    const { result, ctx } = await engine(service).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'change' },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'unchanged' });
    expect(ctx.step.ai.wrap.mock.calls).toEqual([]);
    expect(seen.decided).toEqual([]);
    expect(seen.published).toBe(0);
    expect(seen.ended).toBe(1);
  });

  // Fails if someone counts a change file as changed by its bytes alone: a
  // customer running the edge serves llms.txt with new markers on every
  // read, so the daily check would read the whole site again every day.
  // Fails too if someone stops trusting the bytes: one whose text moved
  // starts research. And fails if someone compares the file with anything
  // but the read the change check started from.
  it.each([
    {
      text: 'the same without markers',
      sameText: [{ url: llms.url, storedSha256: 'e'.repeat(64) }],
      kind: 'unchanged',
    },
    { text: 'changed', sameText: [], kind: 'published' },
  ])(
    'counts a change file whose bytes moved as changed only when its text did: $text',
    async ({ sameText, kind }) => {
      const { service, seen } = research('change', {
        publish: 'published',
        seed: [llms],
        previousHashes: { [llms.url]: 'e'.repeat(64) },
        sameText,
      });

      const { result, error, ctx } = await engine(service).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'change' },
          },
        ],
        steps: providerSteps(),
      });

      expect(error).toBeUndefined();
      expect(result).toMatchObject({ kind });
      expect(seen.published).toBe(kind === 'published' ? 1 : 0);
      // Only a full run asks discovery for what is due (LLD §4.2).
      expect(sentNames(ctx as never)).not.toContain(
        'brand-vault/attempts.requested',
      );
    },
  );

  // Fails if someone stops capturing the pages Open recommendations' edits
  // change, or lets one of them start research: its daily capture is what
  // dates a page change after a fix ships (recommendations HLD 5.5).
  it('captures followed pages with the change files and never counts them as a change', async () => {
    const quickstart = {
      ...llms,
      url: 'https://mailer.test/docs/send-with-nextjs.md',
      kind: 'followed_page',
      sha256: 'f'.repeat(64),
    };
    const { service, seen } = research('change', {
      publish: 'published',
      seed: [llms, quickstart],
    });
    const asked: string[] = [];
    const following: ResearchService = {
      ...service,
      begin: () =>
        Promise.resolve({
          kind: 'started',
          start: {
            ...start('change'),
            followedPages: [{ url: quickstart.url, kind: 'followed_page' }],
          },
        }),
      requestCaptures: (scope, urls, trigger) => {
        asked.push(...urls.map(({ url }) => url));
        return service.requestCaptures(scope, urls, trigger);
      },
    };

    const { result } = await engine(following).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'change' },
        },
      ],
      steps: providerSteps(),
    });

    expect(asked).toEqual([llms.url, quickstart.url]);
    expect(result).toEqual({ kind: 'unchanged' });
    expect(seen.decided).toEqual([]);
  });

  // Fails if someone starts a run while another run of the workspace is in
  // progress: begin answering `waiting` must hold the run on
  // `research.ended` for that workspace, capturing nothing, until a check
  // after the wait starts it (HLD §5).
  it('waits for the running run to end before it captures', async () => {
    const { service } = research('weekly', {
      publish: 'unchanged',
      seed: [homepage],
    });
    const order: string[] = [];
    let checks = 0;
    const waiting: ResearchService = {
      ...service,
      begin: () => {
        checks += 1;
        order.push(`begin-${String(checks)}`);
        return Promise.resolve(
          checks === 1
            ? { kind: 'waiting' }
            : { kind: 'started', start: start('weekly') },
        );
      },
      requestCaptures: (scope, urls, trigger) => {
        order.push('capture');
        return service.requestCaptures(scope, urls, trigger);
      },
    };

    const { result, ctx } = await engine(waiting, {
      // The wait timed out: begin checks again either way.
      waitForEvent: () => {
        order.push('run-ended');
        return null;
      },
    }).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'unchanged' });
    // Each replay calls the answered wait again; what matters is what came first.
    expect([...new Set(order)]).toEqual([
      'begin-1',
      'run-ended',
      'begin-2',
      'capture',
    ]);
    expect(ctx.step.waitForEvent.mock.calls[0]?.[1]).toMatchObject({
      event: 'brand-vault/research.ended',
      if: `async.data.workspaceId == '${SCOPE.workspaceId}'`,
    });
  });

  // Fails if someone reads a capture round that ended for our reason as
  // pages that could not be read: parcelbox-com.test's first fill published no
  // competitors while the worker's collector image was missing (2026-11-09).
  it('fails the run when a capture round ended for our reason', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [],
    });
    const failing: ResearchService = {
      ...service,
      requestCaptures: () =>
        Promise.resolve({
          kind: 'requested',
          requestId: '019a0000-0000-7000-8000-0000000000d1',
          reused: [],
        }),
      readCaptureRound: () =>
        Promise.resolve({
          kind: 'failed',
          cause:
            'The scan could not start because of a problem on our side. Try scanning again.',
        }),
    };

    const { error } = await engine(failing, {
      waitForEvent: () => null,
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: [
        ...providerSteps(),
        { id: 'wake-readiness-for-capture-0', handler: () => ({ ids: [] }) },
      ],
    });

    expect(error).toMatchObject({ name: 'BrandVaultCaptureFailedError' });
  });

  // Fails if someone sends the ask inside the insert's step (a failed send
  // would insert the request twice) or forgets it on `sandbox`: the request
  // would wait for ever, since no worker claims it there.
  it.each([
    { path: 'sandbox', asks: 1, wakes: 0 },
    { path: 'worker', asks: 0, wakes: 1 },
  ] as const)(
    'asks a capture request of its sandbox before each wait on $path',
    async ({ path, asks, wakes }) => {
      const { service } = research('first_fill', {
        publish: 'published',
        seed: [],
      });
      const requestId = '019a0000-0000-7000-8000-0000000000d1';
      const waiting: ResearchService = {
        ...service,
        requestCaptures: () =>
          Promise.resolve({ kind: 'requested', requestId, reused: [] }),
        readCaptureRound: () =>
          Promise.resolve({ kind: 'failed', cause: 'ended for the test' }),
      };

      const { ctx } = await engine(waiting, {
        waitForEvent: () => null,
        capturePath: path,
      }).execute({
        events: [
          {
            name: 'onboarding/research.requested',
            data: { schemaVersion: 1, ...SCOPE },
          },
        ],
        steps: [
          ...providerSteps(),
          { id: 'wake-readiness-for-capture-0', handler: () => ({ ids: [] }) },
        ],
      });

      const sent = vi
        .mocked(ctx.step.sendEvent)
        .mock.calls.filter(
          ([id]) => typeof id === 'string' && id.startsWith('ask-capture-'),
        );
      expect(sent).toHaveLength(asks);
      const wakeEvents = vi
        .mocked(ctx.step.sendEvent)
        .mock.calls.filter(
          ([, event]) =>
            typeof event === 'object' &&
            'name' in event &&
            event.name === 'agent-readiness/work.available',
        );
      expect(wakeEvents).toHaveLength(wakes);
      if (asks === 1)
        expect(sent[0]?.[1]).toEqual({
          name: 'brand-vault/capture.requested',
          id: `capture-requested-${requestId}`,
          data: expect.objectContaining({
            ...SCOPE,
            captureRequestId: requestId,
          }) as unknown,
        });
    },
  );

  // Parcelbox's /sitemap.xml is an index whose sitemaps sit at
  // /sitemap.xml/se and its siblings (local first fill, 2026-11-08). Round 1
  // asks for them as sitemaps; fails if someone stops round 1's follow-up
  // from reading the sitemaps round 1 read, as it reads their llms.txt lists.
  it('follows the sitemaps round 1 read, as it follows their llms.txt', async () => {
    const childSitemap: RoundDocument = {
      ...homepage,
      url: 'https://mailer.test/sitemap.xml/se',
      finalUrl: 'https://mailer.test/sitemap.xml/se',
      kind: 'sitemap',
      sha256: 'e'.repeat(64),
      captureId: '019a0000-0000-7000-8000-0000000000c6',
    };
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, childSitemap],
    });
    const discovered: string[][] = [];
    const following: ResearchService = {
      ...service,
      discover: (_scope, input) => {
        discovered.push(input.documents.map(({ url }) => url));
        return Promise.resolve(
          discovered.length === 1
            ? [{ url: childSitemap.url, kind: 'sitemap' }]
            : [],
        );
      },
    };

    const { result } = await engine(following).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'published' });
    expect(discovered.slice(1)).toContainEqual([childSitemap.url]);
  });

  // Fails if someone lets a dropped model question fail the run: the profile
  // question whose answer can't be read is dropped, reported, and leaves no
  // candidate and no checked key; the run still decides and publishes.
  it('publishes when the profile question is dropped', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs],
    });

    const { result } = await engine(service, {
      reply: {
        finished: false,
        stopReason: 'max_tokens',
        text: null,
        model: 'claude-haiku-5-5',
        requestId: null,
        usage: null,
      },
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      // The profile step is not mocked: the model's reply is read.
      steps: modelSteps(),
    });

    expect(result).toEqual({ kind: 'published' });
    const decided = seen.decided[0];
    expect(
      decided?.candidates.filter(
        ({ source }) => source.kind === 'capture' && source.origin === 'model',
      ),
    ).toEqual([]);
    expect(decided?.checked).not.toContain(
      modelChecked(homepage.url, 'product:name'),
    );
    // What the jobs and steps would have read is not known: nothing they
    // state is retired as no longer read.
    expect(decided?.reads).toEqual(
      expect.arrayContaining(
        ['product:name', 'capability:job', 'capability:documented_step'].map(
          (held) => unreached(held as 'product:name'),
        ),
      ),
    );
    // Which lines the company has is not known either, so no outside
    // question was built and no stored alternative or wording is retired.
    // Fails if someone records no outside reads when the profile is lost.
    expect(decided?.reads).toEqual(
      expect.arrayContaining([
        readsProvider('parallel', 'competitor:competes_with'),
        readsProvider('exa', 'situation:wording'),
      ]),
    );
    expect(seen.published).toBe(1);
  });

  // Agentrail's run of 2026-11-23: Anthropic refused every question with
  // "Your credit balance is too low", the run took it as one failed
  // question, published, and retired the 30 API facts read from its
  // openapi.json. Fails if someone maps a refusal of the account to a failed
  // question again (the run then decides and publishes), or stops the run
  // row from getting its failure cause.
  it('fails the run, and decides and publishes nothing, when the provider refuses the account', async () => {
    const { service, seen } = research('weekly', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs],
    });
    const failed: { runId: string; cause: string }[] = [];
    const recording: ResearchService = {
      ...service,
      failRun: (scope, cause) => {
        failed.push({ runId: scope.runId, cause });
        return Promise.resolve(true);
      },
    };
    const answering = listModel(PRODUCTS);
    const model: BrandVaultModel = {
      provider: 'anthropic',
      ask: (question) =>
        questionOf(question) === 'profile'
          ? Promise.reject(
              new ModelProviderError(
                'anthropic',
                false,
                'Anthropic answered 400 invalid_request_error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
                'req_credit',
                { status: 400, accountRefusal: 'credit' },
              ),
            )
          : answering.ask(question),
    };
    const requested = {
      name: 'brand-vault/research.requested',
      data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
    };
    const runIds: string[] = [];

    const { result, error } = await engine(recording, {
      model,
      onRunId: (runId) => runIds.push(runId),
    }).execute({ events: [requested], steps: modelSteps() });

    expect(result).toBeUndefined();
    expect(error).toMatchObject({ name: 'BrandVaultModelAccountRefusedError' });
    expect(seen.decided).toEqual([]);
    expect(seen.published).toBe(0);

    // Inngest runs the failure handler with the failed run's id.
    const [runId] = runIds;
    await failureEngine(recording, 'failed').execute({
      events: [
        {
          name: 'inngest/function.failed',
          data: {
            function_id: 'brand-vault-test-brand-vault-research',
            run_id: runId,
            error: { name: 'BrandVaultModelAccountRefusedError' },
            event: requested,
          },
        },
      ],
      steps: providerSteps(),
    });
    expect(failed).toEqual([
      { runId: researchRunRowId(runId ?? ''), cause: RESEARCH_FAILED_CAUSE },
    ]);
  });

  // Fails if someone records a probe that gave no help output inside a step
  // (a replayed run loses it) or not at all: the stored `--help` commands of
  // Mailer's CLI would be deleted as no longer read because a runner never
  // took its probe.
  it.each(['unclaimed', 'unavailable'])(
    'retires no CLI command when a probe is %s',
    async (outcome) => {
      const { service, seen } = research('weekly', {
        publish: 'published',
        seed: [homepage, llms, postboxDocs, ...jobPages],
        unclaimedProbe: true,
      });
      if (outcome === 'unavailable')
        service.requestProbes = () => Promise.resolve('unavailable');

      const { result } = await engine(service, {
        model: listModel(PRODUCTS),
      }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(result).toEqual({ kind: 'published' });
      expect(seen.decided[0]?.reads).toContain(unreached('cli:cli_command'));
    },
  );

  // Review of #578 (2026-11-10): every full run asks the company's origin
  // for five `/.well-known/` paths, and most sites answer 404 to some.
  // Fails if someone counts a 404 as a failed read again: the run then says
  // an own page could not be read, so no package's link-back is judged and
  // no rejected package is taken down; and one registry 404 protects every
  // CLI command in the vault. A page that really failed to read still
  // protects them.
  it.each([
    ['answers 404', 'not_found', false],
    ['blocks the reader', 'blocked', true],
  ] as const)(
    'judges stored packages when an own page %s only if the read failed',
    async (_case, status, unread) => {
      const missing = (url: string, kind: string): RoundDocument => ({
        source: 'public',
        url,
        finalUrl: url,
        kind,
        status,
        sha256: null,
        captureId: null,
      });
      const notRead = [
        missing('https://mailer.test/.well-known/mcp.json', 'mcp_server'),
        missing('https://registry.npmjs.org/mailer-old-cli', 'registry'),
      ];
      const { service, seen } = research('weekly', {
        publish: 'published',
        seed: [homepage, llms, postboxDocs, ...jobPages, ...notRead],
        alsoFound: notRead,
      });

      const { result } = await engine(service, {
        model: listModel(PRODUCTS),
      }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(result).toEqual({ kind: 'published' });
      expect(seen.decided[0]?.ownPageUnread).toBe(unread);
      expect(
        seen.decided[0]?.reads?.includes(unreached('cli:cli_command')),
      ).toBe(unread);
    },
  );

  // Greptile on #578: Mailer's stored commands cite the 2.27.1 `--help`
  // output; this week's run probes 2.28.0. Fails if someone records only the
  // new output as read when its help question fails or is dropped: every
  // stored command would be deleted as no longer read, with nothing asked.
  it.each([
    [
      'fails',
      () =>
        Promise.reject(
          new ModelProviderError(
            'anthropic',
            true,
            'Anthropic answered 429 rate_limit_error',
            'req_012',
            { status: 429 },
          ),
        ),
    ],
    [
      'is dropped',
      () =>
        Promise.resolve<BrandVaultReply>({
          finished: false,
          stopReason: 'max_tokens',
          text: null,
          model: 'claude-haiku-5-5',
          requestId: null,
          usage: null,
        }),
    ],
  ])(
    'retires no CLI command when the help question on a new release %s',
    async (_outcome, answer) => {
      const help: RoundDocument = {
        source: 'public',
        url: 'cli+npm://mailer-cli@2.28.0/--help',
        finalUrl: 'cli+npm://mailer-cli@2.28.0/--help',
        kind: 'cli_help',
        status: 'read',
        sha256: 'e'.repeat(64),
        captureId: '019a0000-0000-7000-8000-0000000000c5',
      };
      const { service, seen } = research('weekly', {
        publish: 'published',
        seed: [homepage, llms, postboxDocs, ...jobPages],
        helpOutput: help,
      });
      const answering = listModel(PRODUCTS);
      const asked: string[] = [];
      const model: BrandVaultModel = {
        provider: 'anthropic',
        ask: (question) => {
          if (!question.user.includes(help.finalUrl))
            return answering.ask(question);
          asked.push(question.user);
          return answer();
        },
      };

      const { result, error } = await engine(service, { model }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(error).toBeUndefined();
      expect(result).toEqual({ kind: 'published' });
      expect(asked).not.toEqual([]);
      expect(seen.decided[0]?.reads).toContain(unreached('cli:cli_command'));
    },
  );

  // Greptile on #427, card 20: the model keeps answering 429. Fails if
  // someone lets an exhausted job lister step fail the run, counts a failed
  // answer as answered, or lets one line's failed job lister retire another
  // line's jobs: Emails' job lister fails for good, the run decides and
  // publishes, Broadcasts' jobs are found and checked on the index for
  // Broadcasts only, and nothing is checked for Emails, so no stored Emails
  // job is deleted.
  it("publishes and retires no other line's job when one line's job lister fails for good on a rate limit", async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const answering = listModel(PRODUCTS);
    const model: BrandVaultModel = {
      provider: 'anthropic',
      ask: (question) =>
        questionOf(question) === 'job lister' &&
        listerLine(question) === 'Emails'
          ? Promise.reject(
              new ModelProviderError(
                'anthropic',
                true,
                'Anthropic answered 429 rate_limit_error',
                'req_011',
                { status: 429 },
              ),
            )
          : answering.ask(question),
    };

    const { result, error } = await engine(service, { model }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'published' });
    const decided = seen.decided[0];
    const jobs = (decided?.candidates ?? []).filter(
      ({ attribute }) => attribute === 'job',
    );
    expect(jobs.map(({ entity }) => entity.key.split('/')[0])).toEqual(
      Array.from({ length: JOBS_PER_PRODUCT }, () => 'broadcasts'),
    );
    const checked = decided?.checked ?? [];
    expect(checked).toContain(modelChecked(homepage.url, 'product:name'));
    expect(checked).toContain(
      modelCheckedFor(llms.url, 'capability:job', {
        kind: 'product',
        key: 'broadcasts',
      }),
    );
    expect(checked).not.toContain(
      modelCheckedFor(llms.url, 'capability:job', {
        kind: 'product',
        key: 'emails',
      }),
    );
    expect(checked).not.toContain(modelChecked(llms.url, 'capability:job'));
    expect(seen.published).toBe(1);
  });

  // Fails if someone skips the job lister when the site reader's answer is
  // lost (Q3): the site reader's reply is cut off on every try, so it is
  // asked once and again `VALIDATOR_RETRIES` times, dropped, and each line's
  // job lister still runs, with no situations, and the run publishes.
  // JobBoard at checkpoint 5 (2026-11-21): its API was read from its
  // openapi.json under the company, and no job was ever done on it. Fails
  // if someone gives the job lister only the line's own surfaces again,
  // lists docs or SDKs as job surfaces instead of reading them as sources.
  it("lists the company's own surfaces to each job lister", async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const fromOpenApi = (
      kind: 'api' | 'docs' | 'sdk' | 'mcp_server',
      key: string,
    ): Candidate => ({
      entity: { kind, key },
      attribute: 'belongs_to',
      value: {},
      link: { kind: 'company', key: 'mailer.test' },
      source: {
        kind: 'capture',
        captureId: '019a0000-0000-7000-8000-0000000000c1',
        url: llms.url,
        origin: 'file',
        excerpt: null,
      },
    });
    const withApi: ResearchService = {
      ...service,
      read: async (scope, input) => {
        const read = await service.read(scope, input);
        return input.documents.length === 0
          ? read
          : {
              ...read,
              candidates: [
                ...read.candidates,
                fromOpenApi('api', 'api.mailer.test'),
                fromOpenApi('docs', 'mailer.test/docs'),
                fromOpenApi('sdk', 'npm:mailer'),
                fromOpenApi('mcp_server', 'https://mcp.mailer.test/mcp'),
              ],
            };
      },
    };
    const asked: Asked[] = [];

    const { error } = await engine(withApi, {
      model: listModel(PRODUCTS, asked),
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    const listers = distinct(asked).filter(
      ({ question }) => question === 'job lister',
    );
    expect(listers).toHaveLength(PRODUCTS.length);
    for (const { user } of listers) {
      expect(user).toContain('api, api.mailer.test');
      expect(user).not.toContain('sdk, npm:mailer');
      expect(user).toContain('mcp_server, https://mcp.mailer.test/mcp');
      expect(user).not.toContain('docs, mailer.test/docs');
    }
  });

  it('runs each job lister when the site reader is lost', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const asked: Asked[] = [];
    const answering = listModel(PRODUCTS, asked);
    const model: BrandVaultModel = {
      provider: 'anthropic',
      ask: async (question) => {
        const reply = await answering.ask(question);
        return questionOf(question) === 'site reader'
          ? {
              finished: false,
              stopReason: 'max_tokens',
              text: null,
              model: 'claude-haiku-5-5',
              requestId: null,
              usage: null,
            }
          : reply;
      },
    };

    const { result, error } = await engine(service, { model }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'published' });
    const count = (which: string) =>
      distinct(asked).filter(({ question }) => question === which).length;
    expect(count('site reader')).toBe(1 + VALIDATOR_RETRIES);
    expect(count('job lister')).toBe(PRODUCTS.length);
    const decided = seen.decided[0]?.candidates ?? [];
    expect(decided.filter(({ attribute }) => attribute === 'job')).toHaveLength(
      PRODUCTS.length * JOBS_PER_PRODUCT,
    );
    expect(decided.filter(({ entity }) => entity.kind === 'situation')).toEqual(
      [],
    );
    // The lines' situations are not known this run: fails if someone lets
    // a lost site reader retire every stored wording of those situations.
    expect(seen.decided[0]?.reads).toEqual(
      expect.arrayContaining([readsProvider('exa', 'situation:wording')]),
    );
  });

  // Fails if someone lets an answer outside its schema fail the run, or
  // drops it without asking again with what was wrong: the site reader's
  // first answer has no rows of the right shape, so it is asked again with
  // the problem after the question and its second answer is taken; Emails'
  // job lister answers outside its schema on every try, so it is asked
  // `VALIDATOR_RETRIES` more times and dropped, and the run publishes with
  // Broadcasts' jobs.
  // Fails if someone throws away the whole site reader answer for one
  // situation that names the company, or keeps that situation: the rows
  // that pass stand, the naming row is asked again and then left out and
  // reported (design failure case 11).
  it('keeps the rows that pass when a situation keeps naming the company', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const asked: Asked[] = [];
    const answering = listModel(PRODUCTS, asked);
    const model: BrandVaultModel = {
      provider: 'anthropic',
      ask: async (question) => {
        const reply = await answering.ask(question);
        if (questionOf(question) !== 'site reader') return reply;
        const answer = JSON.parse(reply.text ?? '') as {
          situations: Record<string, string>[];
        };
        const [first] = answer.situations;
        return replyWith({
          ...answer,
          situations: [
            ...answer.situations,
            { ...first, situation: 'teams moving their email to Mailer' },
          ],
        });
      },
    };
    const captureException = vi.fn();
    const telemetry = { ...createNoopTelemetry(), captureException };

    const { result, error } = await engine(service, {
      model,
      telemetry,
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'published' });
    // The retries repeat one prompt, so two distinct asks: the first, and
    // the one naming the row; the report below counts the tries.
    const readers = distinct(asked).filter(
      ({ question }) => question === 'site reader',
    );
    expect(readers).toHaveLength(2);
    expect(readers[1]?.user).toContain('teams moving their email to Mailer');
    const situations = (seen.decided[0]?.candidates ?? []).filter(
      ({ attribute }) => attribute === 'situation',
    );
    expect(situations).toHaveLength(PRODUCTS.length);
    expect(
      situations.some(({ value }) => String(value.text).includes('Mailer')),
    ).toBe(false);
    expect(
      captureException.mock.calls.filter(([reported]) =>
        String((reported as Error).message).startsWith(
          `The site-reader answer still had 1 rows naming the company after ${String(1 + VALIDATOR_RETRIES)} tries`,
        ),
      ),
    ).toHaveLength(1);
  });

  it('asks a broken answer again with what was wrong, then drops one still broken', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const asked: Asked[] = [];
    const answering = listModel(PRODUCTS, asked);
    const model: BrandVaultModel = {
      provider: 'anthropic',
      ask: async (question) => {
        const reply = await answering.ask(question);
        const which = questionOf(question);
        if (which === 'site reader' && !question.user.includes('<problems>')) {
          return replyWith({ categories: 'none' });
        }
        if (which === 'job lister' && listerLine(question) === 'Emails')
          return replyWith({ jobs: [{ name: 'Emails job' }] });
        return reply;
      },
    };
    const captureException = vi.fn();
    const telemetry = { ...createNoopTelemetry(), captureException };

    const { result, error } = await engine(service, {
      model,
      telemetry,
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'published' });
    const readers = distinct(asked).filter(
      ({ question }) => question === 'site reader',
    );
    expect(readers).toHaveLength(2);
    expect(readers[1]?.user).toContain('<problems>');
    // Each try after the first carries the same problems, so the drop's
    // report counts the tries.
    expect(
      captureException.mock.calls.filter(([reported]) =>
        String((reported as Error).message).startsWith(
          `The job-lister:emails answer was dropped after ${String(1 + VALIDATOR_RETRIES)} tries`,
        ),
      ),
    ).toHaveLength(1);
    const decided = seen.decided[0]?.candidates ?? [];
    expect(
      decided.filter(({ entity }) => entity.kind === 'situation').length,
    ).toBeGreaterThan(0);
    expect(
      decided
        .filter(({ attribute }) => attribute === 'job')
        .map(({ entity }) => entity.key.split('/')[0]),
    ).toEqual(Array.from({ length: JOBS_PER_PRODUCT }, () => 'broadcasts'));
  });

  // Fails if someone reintroduces a question per page (Mailer's first fill
  // asked about 1,300 a run), one job lister for every line, a site reader
  // per line, or drops the top-5 cut: a first fill asks one profile
  // question, one site reader, one job lister per line and one steps
  // question per line's top five jobs, over Mailer's two lines of six jobs
  // each, and nothing else. Fails too if someone asks the steps question or
  // the job lister through another question's adapter or model.
  it('asks one profile, one site reader, one job lister per line and one steps per top-5 job, each through its own adapter', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const asked: Asked[] = [];
    const askedOfSteps: Asked[] = [];
    const askedOfLister: Asked[] = [];

    const { result, error } = await engine(service, {
      model: listModel(PRODUCTS, asked),
      questionModels: {
        steps: listModel(PRODUCTS, askedOfSteps),
        jobLister: {
          model: listModel(PRODUCTS, askedOfLister),
          modelId: 'gpt-6-luna',
          layout: 'developer_message',
        },
      },
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'published' });
    const tally: Record<string, number> = {};
    for (const { question } of distinct([
      ...asked,
      ...askedOfSteps,
      ...askedOfLister,
    ]))
      tally[question] = (tally[question] ?? 0) + 1;
    expect(tally).toEqual({
      profile: 1,
      'site reader': 1,
      'job lister': PRODUCTS.length,
      steps: PRODUCTS.length * 5,
    });
    // The steps questions go to GPT-6 Luna, through the steps question's own
    // adapter: one asked through another question's would reach Anthropic,
    // which has no such model.
    expect(
      asked.filter(({ question }) =>
        ['steps', 'job lister'].includes(question),
      ),
    ).toEqual([]);
    expect(
      askedOfSteps.every(
        ({ question, model }) =>
          question === 'steps' && model.startsWith('gpt-'),
      ),
    ).toBe(true);
    expect(
      askedOfLister.every(
        ({ question, model }) =>
          question === 'job lister' && model === 'gpt-6-luna',
      ),
    ).toBe(true);
  });

  // Fails if someone asks a research run's questions through models that
  // record their spend against anything but that run.
  it('asks its questions through models recording against the research run', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const spentFor: SpendAttribution[] = [];

    const { error } = await engine(service, {
      model: listModel(PRODUCTS),
      spentFor,
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    const { runId } = start('first_fill');
    if (runId === null) throw new Error('the run started with no row');
    expect(spentFor.length).toBeGreaterThan(0);
    expect(new Set(spentFor.map((spend) => JSON.stringify(spend)))).toEqual(
      new Set([JSON.stringify(spendFor.researchRun(SCOPE, runId))]),
    );
  });

  // Fails if someone reads only round 1's pages: a package only a job's
  // quickstart installs (captured by the list stages) never reaches the
  // code readers, so its registry document is never asked for.
  it('reads the pages the list stages captured for the packages they install', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const [quickstart] = jobPages;
    const registry = {
      url: 'https://registry.npmjs.org/mailer',
      kind: 'registry',
    };
    const requested: string[] = [];
    const installs: ResearchService = {
      ...service,
      read: async (scope, input) => {
        const read = await service.read(scope, input);
        return input.documents.some(({ url }) => url === quickstart?.url)
          ? { ...read, urls: [registry] }
          : read;
      },
      requestCaptures: (scope, urls, runTrigger) => {
        requested.push(...urls.map(({ url }) => url));
        return service.requestCaptures(scope, urls, runTrigger);
      },
    };

    const { error } = await engine(installs, {
      model: listModel(PRODUCTS),
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(requested).toContain(registry.url);
  });

  // Fails if someone removes the hash gate (R9): a weekly refresh whose
  // profile pages are the bytes its newest answer read keeps the stored
  // products and asks no profile question; one whose homepage moved asks it.
  // Fails too if someone gates on the newest read instead: pages unchanged
  // since a run whose profile question was dropped have no recorded answer,
  // so the question is asked again. And fails if someone gates on the facts'
  // evidence again: the stored answer cited nothing from llms.txt, which then
  // never matched, and the profile was asked on every refresh. And fails if
  // someone gates on bytes alone: a homepage behind the edge has new markers
  // on every read, and the profile would be asked on every refresh. And
  // fails if someone compares a moved page with anything but the bytes its
  // newest answer read, or lets one unchanged page stand for all.
  const profileRead = (homeSha: string) => ({
    profile: [
      { url: homepage.url, sha256: homeSha },
      { url: llms.url, sha256: LLMS_SHA },
    ],
  });
  it.each([
    {
      pages: 'unchanged',
      newest: profileRead(HOME_SHA),
      profileAsked: 0,
      storedRead: 1,
    },
    {
      pages: 'unchanged, with a page its answer cited nothing from',
      newest: profileRead(HOME_SHA),
      // Only the homepage holds a live fact of the profile's answer.
      answered: [
        {
          url: homepage.url,
          sha256: HOME_SHA,
          entity: { kind: 'company' as const, key: 'mailer.test' },
          attribute: 'name' as const,
          link: null,
        },
      ],
      profileAsked: 0,
      storedRead: 1,
    },
    {
      pages: 'with a moved homepage',
      newest: profileRead('f'.repeat(64)),
      profileAsked: 1,
      storedRead: 0,
    },
    {
      pages: 'unchanged since a dropped profile question',
      newest: {},
      profileAsked: 1,
      storedRead: 0,
    },
    {
      // A customer running the edge: new markers on every read.
      pages: "with a homepage moved only by the edge's markers",
      newest: profileRead('f'.repeat(64)),
      sameText: [{ url: homepage.url, storedSha256: 'f'.repeat(64) }],
      profileAsked: 0,
      storedRead: 1,
    },
    {
      pages: "with two pages moved, one only by the edge's markers",
      newest: {
        profile: [
          { url: homepage.url, sha256: 'f'.repeat(64) },
          { url: llms.url, sha256: 'd'.repeat(64) },
        ],
      },
      sameText: [{ url: homepage.url, storedSha256: 'f'.repeat(64) }],
      profileAsked: 1,
      storedRead: 0,
    },
  ])(
    'asks the profile question on a weekly refresh unless its stored answer stands: $pages',
    async ({ newest, profileAsked, storedRead, ...rest }) => {
      const { service, seen } = research('weekly', {
        publish: 'unchanged',
        seed: [homepage, llms, postboxDocs],
        // The newest run read these very bytes, whatever its questions did.
        previousHashes: { [homepage.url]: HOME_SHA, [llms.url]: LLMS_SHA },
        newest,
        ...('answered' in rest ? { answered: rest.answered } : {}),
        ...('sameText' in rest ? { sameText: rest.sameText } : {}),
      });
      const asked: Asked[] = [];

      const { result, error } = await engine(service, {
        model: listModel([], asked),
      }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(error).toBeUndefined();
      expect(result).toEqual({ kind: 'unchanged' });
      expect(
        distinct(asked).filter(({ question }) => question === 'profile'),
      ).toHaveLength(profileAsked);
      expect(seen.storedProducts).toBe(storedRead);
      // A profile asked again checks its facts on its pages; one read from
      // the stored vault checks nothing, so nothing stored is deleted.
      expect(
        seen.decided[0]?.checked.includes(
          modelChecked(homepage.url, 'company:name'),
        ),
      ).toBe(profileAsked === 1);
    },
  );

  // Fails if someone checks a job's pages for every job's steps: a weekly
  // refresh asks Emails job 0 again over its page, and the steps a stored
  // job no longer among the top ones read from that same page would be
  // marked checked and deleted as unstated.
  it('checks a shared job page only for the job whose steps were asked', async () => {
    const page = jobPage('Emails', 0);
    const { service, seen } = research('weekly', {
      publish: 'unchanged',
      seed: [homepage, llms, postboxDocs, ...jobPages],
      answered: [
        {
          url: page.url,
          sha256: page.sha256 ?? '',
          entity: { kind: 'capability', key: 'send-a-batch-of-emails' },
          attribute: 'documented_step',
          link: null,
        },
      ],
    });
    const asked: Asked[] = [];

    const { error } = await engine(service, {
      model: listModel(PRODUCTS, asked),
    }).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    const checked = seen.decided[0]?.checked ?? [];
    expect(checked).not.toContain(
      modelChecked(page.url, 'capability:documented_step'),
    );
    expect(
      checked.filter((key) =>
        key.startsWith(
          `model ${page.url} capability:documented_step capability:`,
        ),
      ),
    ).toHaveLength(1);
  });

  // Fails if someone asks the site reader or a job lister again on a
  // refresh whose pages did not change (R9), lets a job lister stand while
  // the site reader is asked again, or lets a line's job lister stand while
  // one of its top jobs has no pages: that job's steps question was refused,
  // so its stored steps cite nothing and the steps would never be asked
  // again (Greptile, #577). A job whose newest steps answer read a page,
  // even one that found no steps, has its pages, and its line's job lister
  // stands; Broadcasts has no stored job, so its job lister stands too.
  const understandingRead = {
    ...profileRead(HOME_SHA),
    'site reader': [
      { url: homepage.url, sha256: HOME_SHA },
      { url: llms.url, sha256: LLMS_SHA },
    ],
    ...Object.fromEntries(
      PRODUCTS.map((name) => [
        `job lister ${name.toLowerCase()}`,
        [
          { url: llms.url, sha256: LLMS_SHA },
          { url: homepage.url, sha256: HOME_SHA },
        ],
      ]),
    ),
  };
  const emailsJob = 'emails/send-an-email';
  it.each([
    {
      case: "a top job's steps were answered over a page",
      newest: {
        ...understandingRead,
        [`steps ${emailsJob}`]: [
          { url: jobPage('Emails', 0).url, sha256: 'e'.repeat(64) },
        ],
      },
      readerAsked: 0,
      listersAsked: [],
    },
    {
      case: "a top job's steps were never answered",
      newest: understandingRead,
      readerAsked: 0,
      listersAsked: ['Emails'],
    },
    // Agentrail (2026-11-22): a job its lister cited no page for never has
    // its steps asked, so its line was listed again on every full run and
    // the rewording replaced 4-5 jobs each time. Fails if someone lets a
    // top job with no pages re-list its line whatever the lister cited.
    {
      case: 'the lister cited no page for a top job',
      newest: understandingRead,
      listed: { [emailsJob]: [] },
      readerAsked: 0,
      listersAsked: [],
    },
    // Fails if someone stands on any recorded listing: the lister cited a
    // page, so the job's steps question was dropped or that page unread.
    {
      case: "a top job's steps were dropped over the page the lister cited",
      newest: understandingRead,
      listed: { [emailsJob]: [jobPage('Emails', 0).url] },
      readerAsked: 0,
      listersAsked: ['Emails'],
    },
    {
      case: "the site reader's pages moved",
      newest: {
        ...understandingRead,
        'site reader': [{ url: homepage.url, sha256: 'f'.repeat(64) }],
        [`steps ${emailsJob}`]: [
          { url: jobPage('Emails', 0).url, sha256: 'e'.repeat(64) },
        ],
      },
      readerAsked: 1,
      listersAsked: ['Emails', 'Broadcasts'],
    },
  ])(
    'asks the understanding again on a weekly refresh only where it cannot stand: $case',
    async ({ newest, listed, readerAsked, listersAsked }) => {
      const { service } = research('weekly', {
        publish: 'unchanged',
        seed: [homepage, llms, postboxDocs, ...jobPages],
        previousHashes: { [homepage.url]: HOME_SHA, [llms.url]: LLMS_SHA },
        newest,
        ...(listed === undefined ? {} : { listed }),
      });
      const stored: ResearchService = {
        ...service,
        storedProducts: () =>
          Promise.resolve(
            PRODUCTS.map((name) => ({
              key: name.toLowerCase(),
              name,
              line: name,
              surfaces: [],
            })),
          ),
        storedJobs: (_scope, productKey) =>
          Promise.resolve(
            productKey === 'emails'
              ? [
                  {
                    key: emailsJob,
                    name: 'Send an email',
                    importance: 4,
                    productKey,
                    pages: [],
                  },
                ]
              : [],
          ),
      };
      const asked: Asked[] = [];

      const { error } = await engine(stored, {
        model: listModel(PRODUCTS, asked),
      }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(error).toBeUndefined();
      const ofKind = (which: string) =>
        distinct(asked).filter(({ question }) => question === which);
      expect(ofKind('site reader')).toHaveLength(readerAsked);
      expect(
        ofKind('job lister').map(({ user }) =>
          lineName(
            questionPart(user, 'line').slice(
              '<line>'.length,
              questionPart(user, 'line').indexOf('</line>'),
            ),
          ),
        ),
      ).toEqual(listersAsked);
    },
  );

  // JobBoard and Mailer at checkpoint 5 (2026-11-21): their stored job
  // lists were made before the company's surfaces were listed, and a job
  // lister whose line's pages did not move stood, so their API never reached
  // a job. Fails if someone lets a job lister stand on its line's pages
  // alone: a vault whose answer did not read the document a company surface
  // came from lists again, and one that read it at the same bytes stands.
  const openapi: RoundDocument = {
    source: 'public',
    url: 'https://mailer.test/openapi.json',
    finalUrl: 'https://mailer.test/openapi.json',
    kind: 'openapi',
    status: 'read',
    sha256: 'a'.repeat(64),
    captureId: '019a0000-0000-7000-8000-0000000000c9',
  };
  const answeredSteps = {
    [`steps ${emailsJob}`]: [
      { url: jobPage('Emails', 0).url, sha256: 'e'.repeat(64) },
    ],
  };
  it.each([
    {
      case: 'before the company surfaces were listed',
      newest: { ...understandingRead, ...answeredSteps },
      listersAsked: ['Emails', 'Broadcasts'],
    },
    {
      case: 'over the same openapi.json',
      newest: {
        ...understandingRead,
        ...answeredSteps,
        ...Object.fromEntries(
          PRODUCTS.map((name) => [
            `job lister ${name.toLowerCase()}`,
            [
              { url: llms.url, sha256: LLMS_SHA },
              { url: homepage.url, sha256: HOME_SHA },
              { url: openapi.url, sha256: 'a'.repeat(64) },
            ],
          ]),
        ),
      },
      listersAsked: [],
    },
  ])(
    'lists jobs again when the company surfaces were read anew: $case',
    async ({ newest, listersAsked }) => {
      const { service } = research('weekly', {
        publish: 'unchanged',
        seed: [homepage, llms, postboxDocs, openapi, ...jobPages],
        alsoFound: [openapi],
        previousHashes: {
          [homepage.url]: HOME_SHA,
          [llms.url]: LLMS_SHA,
          [openapi.url]: 'a'.repeat(64),
        },
        newest,
      });
      const withApi: ResearchService = {
        ...service,
        read: async (scope, input) => {
          const read = await service.read(scope, input);
          return input.documents.some(({ url }) => url === openapi.url)
            ? {
                ...read,
                candidates: [
                  ...read.candidates,
                  {
                    entity: { kind: 'api', key: 'api.mailer.test' },
                    attribute: 'belongs_to',
                    value: {},
                    link: { kind: 'company', key: 'mailer.test' },
                    source: {
                      kind: 'capture',
                      captureId: openapi.captureId ?? '',
                      url: openapi.url,
                      origin: 'file',
                      excerpt: null,
                    },
                  },
                ],
              }
            : read;
        },
        storedProducts: () =>
          Promise.resolve(
            PRODUCTS.map((name) => ({
              key: name.toLowerCase(),
              name,
              line: name,
              surfaces: [],
            })),
          ),
        storedJobs: (_scope, productKey) =>
          Promise.resolve(
            productKey === 'emails'
              ? [
                  {
                    key: emailsJob,
                    name: 'Send an email',
                    importance: 4,
                    productKey,
                    pages: [],
                  },
                ]
              : [],
          ),
      };
      const asked: Asked[] = [];

      const { error } = await engine(withApi, {
        model: listModel(PRODUCTS, asked),
      }).execute({
        events: [
          {
            name: 'brand-vault/research.requested',
            data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
          },
        ],
        steps: modelSteps(),
      });

      expect(error).toBeUndefined();
      expect(
        distinct(asked)
          .filter(({ question }) => question === 'job lister')
          .map(({ user }) =>
            lineName(
              questionPart(user, 'line').slice(
                '<line>'.length,
                questionPart(user, 'line').indexOf('</line>'),
              ),
            ),
          ),
      ).toEqual(listersAsked);
    },
  );

  // Fails if someone checks a shared index for every stored job: the job
  // listers answer for Emails and Broadcasts, so the index is checked only
  // for their jobs, and the stored job of Audiences, a line the profile no
  // longer lists, is not deleted as unstated.
  it('checks a shared index only for the lines whose job lister answered', async () => {
    const { service, seen } = research('weekly', {
      publish: 'unchanged',
      seed: [homepage, llms, postboxDocs, ...jobPages],
      newest: profileRead(HOME_SHA),
      answered: [
        {
          url: llms.url,
          sha256: LLMS_SHA,
          entity: { kind: 'capability', key: 'audiences/add-a-contact' },
          attribute: 'belongs_to',
          link: { kind: 'product', key: 'audiences' },
        },
      ],
    });
    const stored: ResearchService = {
      ...service,
      storedProducts: () =>
        Promise.resolve(
          PRODUCTS.map((name) => ({
            key: name.toLowerCase(),
            name,
            line: name,
            surfaces: [],
          })),
        ),
    };
    const asked: Asked[] = [];

    const { error } = await engine(stored, {
      model: listModel(PRODUCTS, asked),
    }).execute({
      events: [
        {
          name: 'brand-vault/research.requested',
          data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    expect(
      distinct(asked).filter(({ question }) => question === 'job lister'),
    ).toHaveLength(PRODUCTS.length);
    const checked = seen.decided[0]?.checked ?? [];
    expect(checked).not.toContain(modelChecked(llms.url, 'capability:job'));
    for (const key of ['emails', 'broadcasts'])
      expect(checked).toContain(
        modelCheckedFor(llms.url, 'capability:job', { kind: 'product', key }),
      );
    expect(checked).not.toContain(
      modelCheckedFor(llms.url, 'capability:job', {
        kind: 'product',
        key: 'audiences',
      }),
    );
  });

  // Fails if someone keys a job without its line, files it under another
  // line, or lists another line's name as the line asked about: each line's
  // job lister is asked about that line with the line the profile quoted,
  // and each job is a capability `<line>/<job>` of that line.
  it("files each line's jobs under that line", async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, ...jobPages],
    });
    const asked: Asked[] = [];

    const { error } = await engine(service, {
      model: listModel(PRODUCTS, asked),
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    const listers = distinct(asked).filter(
      ({ question }) => question === 'job lister',
    );
    expect(
      listers.map(({ user }) => questionPart(user, 'line').split('\n')[0]),
    ).toEqual([
      '<line>Emails: "Emails"</line>',
      '<line>Broadcasts: "Broadcasts"</line>',
    ]);
    const owners = new Map(
      (seen.decided[0]?.candidates ?? []).flatMap(
        ({ entity, attribute, link }) =>
          entity.kind === 'capability' && attribute === 'belongs_to'
            ? [[entity.key, link?.key]]
            : [],
      ),
    );
    expect(owners.get('emails/emails-job-0')).toBe('emails');
    expect(owners.get('broadcasts/broadcasts-job-0')).toBe('broadcasts');
    expect(owners.size).toBe(PRODUCTS.length * JOBS_PER_PRODUCT);
  });

  // Fails if someone reads a line's own page instead of the indexes again
  // (Agentrail's recommendations.md gave Recommendations every page, and
  // the rest of the index no product): Emails' job lister reads Mailer's
  // llms.txt and Emails' own page as well.
  it("reads a line's own page as well as the indexes", async () => {
    const own: RoundDocument = {
      source: 'public',
      url: 'https://mailer.test/docs/emails.md',
      finalUrl: 'https://mailer.test/docs/emails.md',
      kind: 'llms_txt',
      status: 'read',
      sha256: 'f'.repeat(64),
      captureId: '019a0000-0000-7000-8000-0000000000c5',
    };
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, llms, postboxDocs, own, ...jobPages],
    });
    const withOwnPage: ResearchService = {
      ...service,
      sectionFiles: (_scope, input) =>
        Promise.resolve(
          input.products.map(({ key }) => ({
            key,
            url: key === 'emails' ? own.url : null,
          })),
        ),
    };
    const asked: Asked[] = [];

    const { error } = await engine(withOwnPage, {
      model: listModel(PRODUCTS, asked),
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: modelSteps(),
    });

    expect(error).toBeUndefined();
    const [emails] = distinct(asked).filter(
      ({ question, user }) =>
        question === 'job lister' && user.includes('<line>Emails'),
    );
    expect(emails?.user).toContain(`source="${llms.url}" kind="docs_index">`);
    expect(emails?.user).toContain(
      `source="${own.url}" kind="page of Emails">`,
    );
  });

  // Fails if someone lets a connection run publish before the first
  // version: connecting GitHub during Setup must not publish one before
  // Finish Setup, so the run ends at begin with no row (O7).
  it('skips a connection run before the first version', async () => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage],
    });
    let begun = 0;
    const noVersion: ResearchService = {
      ...service,
      hasPublishedVersion: () => Promise.resolve(false),
      begin: (scope, input, runId, inngestRunId) => {
        begun += 1;
        return service.begin(scope, input, runId, inngestRunId);
      },
    };

    const { result, ctx } = await engine(noVersion).execute({
      events: [
        {
          name: 'integrations/connection.completed',
          data: { schemaVersion: 1, ...SCOPE, provider: 'github' },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'skipped' });
    expect(begun).toBe(0);
    expect(seen.published).toBe(0);
    expect(sentNames(ctx as never)).toEqual([]);
  });

  // Fails if someone drops the first fill's GitHub read: connection runs
  // wait for the first version, so the first fill is the one that reads a
  // connection's private documents (O7).
  it("reads the workspace's GitHub connection in the first fill", async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });
    const packageJson: RoundDocument = {
      source: 'private',
      url: 'https://github.com/mailer/mailer-node/blob/main/package.json',
      finalUrl: 'https://github.com/mailer/mailer-node/blob/main/package.json',
      kind: 'repository_file',
      status: 'read',
      sha256: 'e'.repeat(64),
      fetchedAt: '2026-11-04T09:00:00.000Z',
    };
    const read: string[] = [];
    const ended: string[] = [];
    const withGithub: ResearchService = {
      ...service,
      readGithub: () => Promise.resolve([packageJson]),
      read: (scope, input) => {
        read.push(...input.documents.map(({ url }) => url));
        return service.read(scope, input);
      },
      endRun: (scope, documents) => {
        ended.push(...documents.map(({ url }) => url));
        return service.endRun(scope, documents);
      },
    };

    const { result } = await engine(withGithub).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'published' });
    expect(read).toContain(packageJson.url);
    expect(ended).toContain(packageJson.url);
  });

  it.each([
    // Fails if someone switches begin to a random id or the event's id: the
    // failure handler fails the row of `researchRunRowId(run_id)`, so begin
    // must have inserted the row under that same id, or a failed run stays
    // running for ever.
    {
      ended: 'failed',
      name: 'inngest/function.failed',
      extra: {
        error: { name: 'Error', message: 'Researching the brand failed' },
      },
    },
    // Fails if someone lets a cancelled run leave its row open: `onFailure`
    // does not run on a cancel, so the cancelled function must fail the
    // row of `researchRunRowId(run_id)` and announce the end, or every later
    // run of the workspace waits on it (BV6).
    {
      ended: 'cancelled',
      name: 'inngest/function.cancelled',
      extra: { error: { error: 'function cancelled' } },
    },
  ] as const)(
    'fails the same row begin inserted when the run $ended',
    async ({ ended, name, extra }) => {
      const { service } = research('weekly', {
        publish: 'unchanged',
        seed: [homepage],
      });
      const inngestRunIds: string[] = [];
      const begun: string[] = [];
      const failed: string[] = [];
      const recording: ResearchService = {
        ...service,
        begin: (scope, input, runId, inngestRunId) => {
          begun.push(runId);
          return service.begin(scope, input, runId, inngestRunId);
        },
        failRun: (scope) => {
          failed.push(scope.runId);
          return Promise.resolve(true);
        },
      };
      const requested = {
        name: 'brand-vault/research.requested',
        data: { schemaVersion: 1, ...SCOPE, trigger: 'weekly' },
      };

      await engine(recording, {
        onRunId: (runId) => inngestRunIds.push(runId),
      }).execute({ events: [requested], steps: providerSteps() });
      const runId = inngestRunIds.find(
        (id) => researchRunRowId(id) === begun[0],
      );
      expect(runId).toBeDefined();
      const { ctx } = await failureEngine(recording, ended).execute({
        events: [
          {
            name,
            data: {
              function_id: 'brand-vault-test-brand-vault-research',
              run_id: runId,
              ...extra,
              event: requested,
            },
          },
        ],
        steps: providerSteps(),
      });

      expect(failed).toEqual([begun[0]]);
      expect(sentNames(ctx as never)).toEqual(['brand-vault/research.ended']);
    },
  );

  // Fails if someone drops the DNS hosts from round 1's capture: Mailer's
  // pages name no app. host, app.mailer.test resolves, so its root page is
  // asked for with round 1, where the capture decides whether a page is
  // there (D29).
  it('asks round 1 for a missing surface host that DNS resolves', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
      resolving: ['app.mailer.test'],
    });
    const requested: string[] = [];
    const recording: ResearchService = {
      ...service,
      requestCaptures: (scope, urls, runTrigger) => {
        requested.push(...urls.map(({ url }) => url));
        return service.requestCaptures(scope, urls, runTrigger);
      },
    };

    const { error } = await engine(recording).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(error).toBeUndefined();
    expect(requested).toContain('https://app.mailer.test/');
    expect(requested).not.toContain('https://api.mailer.test/');
  });

  it.each<{
    source: string;
    exhaustedStep: string;
  }>([
    // Fails if someone lets a fallback step's last failure fail the run:
    // once the dns-hosts step's retries run out (DNS timing out or answering
    // SERVFAIL every time), the run goes on without the hosts and publishes
    // (BV7).
    {
      source: 'the DNS lookup fails for good',
      exhaustedStep: 'dns-hosts',
    },
    // Fails if someone lets the first fill's GitHub read fail the first
    // fill: once the read-github step's retries run out, the first fill goes
    // on with the site and publishes (BV7).
    { source: 'read-github fails for good', exhaustedStep: 'read-github' },
  ])('publishes the first fill when $source', async ({ exhaustedStep }) => {
    const { service, seen } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });

    const { result } = await engine(service, { exhaustedStep }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(result).toEqual({ kind: 'published' });
    expect(seen.published).toBe(1);
  });

  // Fails if someone reports a fallback step's last failure from the run's
  // own body again. The failed-job reporter's onStepError already reports
  // it, and Inngest replays the body on every later request, so production
  // reported one Cert Spotter 429 four times for one run (2026-11-16).
  it('leaves a fallback step’s last failure to the failed-job reporter', async () => {
    const { service } = research('first_fill', {
      publish: 'published',
      seed: [homepage, postboxDocs],
    });
    const captureException = vi.fn();
    const telemetry = { ...createNoopTelemetry(), captureException };

    await engine(service, {
      exhaustedStep: 'dns-hosts',
      telemetry,
    }).execute({
      events: [
        {
          name: 'onboarding/research.requested',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      steps: providerSteps(),
    });

    expect(captureException).not.toHaveBeenCalled();
  });
});

/**
 * The `_inngest` key Inngest adds to an invoked run's `event.data`, beside
 * the caller's own fields. Its fields here follow Inngest's invoke metadata
 * (who invoked, and the correlation id); the local proof of 2026-11-04 saw
 * the key itself, every child run failing on it.
 */
const INVOKE_METADATA = {
  _inngest: {
    source_app_id: 'argus-api',
    source_fn_id: 'argus-api-brand-vault-research',
    source_fn_v: 1,
    invoke_correlation_id: '01JBRANDVAULTRUN.alternatives:mailer',
  },
};

describe('the research child runs', () => {
  // Fails if someone makes the child's schema reject Inngest's own invoke
  // fields: `step.invoke` delivers the parent's data with `_inngest` in it,
  // so a strict parse of `event.data` failed every child run before it
  // started.
  it.each([
    {
      child: 'brand-vault-research-provider',
      run: (inngest: Inngest) =>
        new InngestTestEngine({
          function: createBrandVaultResearchProviderFunction(inngest, {
            alternatives: {
              start: () => Promise.resolve({ taskId: 'trun_1' }),
              poll: () => Promise.resolve({ kind: 'answered', values: [] }),
            },
            telemetry: createNoopTelemetry(),
          }),
        }).execute({
          events: [
            {
              name: 'inngest/function.invoked',
              data: {
                question: OUTSIDE_QUESTIONS.alternatives[0]?.question,
                ...INVOKE_METADATA,
              },
            },
          ],
        }),
      expected: { kind: 'answered', values: [] },
    },
  ])(
    '$child reads its input as step.invoke delivers it',
    async ({ run, expected }) => {
      const inngest = new Inngest({
        id: 'brand-vault-test',
        logger: pino({ enabled: false }),
      });

      const { result, error } = await run(inngest);

      expect(error).toBeUndefined();
      expect(result).toEqual(expected);
    },
  );
});

describe('verifyCompetitors', () => {
  // PostBox's homepage (synthetic) as Mailer's first fill reads it:
  // https://postbox.test/ asked for its Markdown copy, which ended on
  // www.parentco.test. Fails if someone verifies the final URL's domain again
  // (PostBox is lost, as it was live) or drops the page it ended on.
  it('verifies the domain asked for and path-scopes the page it redirected to', async () => {
    const body = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/postbox-homepage.md',
        import.meta.url,
      ),
    );
    // The bytes, read back as one chunk.
    const store = {
      profileId: 'readiness',
      read: () => Promise.resolve([body]),
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const captureId = '019a0000-0000-7000-8000-0000000000c4';
    const source = {
      kind: 'capture',
      captureId,
      url: 'https://postbox.test/',
      origin: 'page',
      excerpt: null,
    } as const;
    const website = {
      kind: 'website',
      key: 'www.parentco.test/en-us/postbox',
    } as const;

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          entity: { kind: 'competitor', key: 'postbox.test' },
          attribute: 'name',
          value: { text: 'PostBox' },
          link: null,
          source: {
            ...source,
            url: 'https://mailer.test/migrate/postbox.md',
            origin: 'model',
          },
        },
      ],
      documents: [
        {
          source: 'public',
          url: 'https://postbox.test/',
          finalUrl: 'https://www.parentco.test/en-us/postbox.md',
          kind: 'competitor_homepage',
          status: 'read',
          sha256: 'd'.repeat(64),
          captureId,
        },
      ],
    });

    expect(verified).toEqual({
      domains: ['postbox.test'],
      // The name its own homepage uses wins the competitor's name.
      homepageNames: [{ domain: 'postbox.test', names: ['PostBox'] }],
      redirectHosts: [
        {
          entity: website,
          attribute: 'belongs_to',
          value: {},
          link: { kind: 'competitor', key: 'postbox.test' },
          source,
        },
        {
          entity: website,
          attribute: 'host',
          value: { host: 'www.parentco.test', path: '/en-us/postbox' },
          link: null,
          source,
        },
      ],
      rekeyed: [],
    });
  });

  // GitHub-hosted runners, the alternative Buildrunner's runners are most
  // weighed against, has no site of its own: github.com's homepage does not
  // name it, its maker's docs page does. The fixture models that distinction.
  // Fails if someone removes the maker-page
  // fallback (it is dropped as unverified, outside research edge case 10),
  // names it by github.com, GitHub's whole domain, or looks for the page only
  // under the kind the maker page asked for it as.
  it("verifies a product with no site of its own on its maker's page", async () => {
    const page = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/github-hosted-runners-trimmed.html',
        import.meta.url,
      ),
    );
    const store = {
      profileId: 'readiness',
      read: () => Promise.resolve([page]),
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const captureId = '019a0000-0000-7000-8000-0000000000c5';
    const pageUrl =
      'https://docs.github.com/en/actions/concepts/runners/github-hosted-runners';
    const key =
      'docs.github.com/en/actions/concepts/runners/github-hosted-runners';

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          // The checker keys an alternative given with its maker's page by
          // that page from the start (`makerPage`).
          entity: { kind: 'competitor', key },
          attribute: 'name',
          value: { text: 'GitHub-hosted runners' },
          link: null,
          source: {
            kind: 'research',
            captureId: '019a0000-0000-7000-8000-0000000000c6',
            url: 'https://www.buildrunner.test/blog/github-hosted-runners',
            provider: 'parallel',
            confidence: 'high',
            excerpt: { text: 'GitHub-hosted runners', located: true },
          },
        },
      ],
      documents: [
        // github.com's homepage was not read this run.
        {
          source: 'public',
          url: 'https://github.com/',
          finalUrl: 'https://github.com/',
          kind: 'competitor_homepage',
          status: 'blocked',
          sha256: null,
          captureId: null,
        },
        {
          source: 'public',
          url: pageUrl,
          finalUrl: pageUrl,
          // Parallel cited the page it read, so the round captured it as
          // cited before the maker page asked for it: the same page.
          kind: 'cited',
          status: 'read',
          sha256: 'e'.repeat(64),
          captureId,
        },
      ],
      sites: [{ key, domain: 'github.com', host: null, page: pageUrl }],
    });

    expect(verified.domains).toEqual([key]);
    expect(verified.rekeyed).toEqual([]);
    expect(verified.homepageNames).toEqual([
      { domain: key, names: ['GitHub-hosted runners'] },
    ]);
    expect(verified.redirectHosts).toContainEqual(
      expect.objectContaining({
        entity: { kind: 'website', key },
        attribute: 'belongs_to',
        link: { kind: 'competitor', key },
      }),
    );
  });

  // DevGuides's Dbcloud vs Firebase guide weighs Firebase, which lives on
  // firebase.google.test; Firebase's homepage (synthetic)
  // names it, google.com's does not. Fails if someone keys a product on a
  // bigger company's sub-domain by that company's whole domain again (it is
  // never named by firebase.google.test), or lets a sub-domain's homepage
  // stand for its maker's: "Google", which the company's pages name, is not
  // verified by Firebase's homepage.
  it("verifies a product on a bigger company's sub-domain on that host's own homepage", async () => {
    const fixture = (file: string) =>
      readFileSync(
        new URL(`../../../fixtures/brand-vaults/${file}`, import.meta.url),
      );
    const bodies = new Map([
      ['d'.repeat(64), fixture('devguides-dbcloud-vs-firebase-trimmed.html')],
      ['e'.repeat(64), fixture('firebase-homepage-trimmed.html')],
    ]);
    const store = {
      profileId: 'readiness',
      read: ({ blobKey }: { blobKey: string }) => {
        const body = [...bodies].find(([sha]) => String(blobKey).endsWith(sha));
        if (body === undefined) throw new Error(`no capture at ${blobKey}`);
        return Promise.resolve([body[1]]);
      },
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const company = { name: 'Dbcloud', domain: 'dbcloud.example' };
    const guide =
      'https://devguides.test/community/guides/scaling-nodejs/dbcloud-vs-firebase/';
    const documents: RoundDocument[] = [
      {
        source: 'public',
        url: guide,
        finalUrl: guide,
        kind: 'cited',
        status: 'read',
        sha256: 'd'.repeat(64),
        captureId: '019a0000-0000-7000-8000-0000000000d1',
      },
      {
        source: 'public',
        url: 'https://firebase.google.test/',
        finalUrl: 'https://firebase.google.test/',
        kind: 'competitor_homepage',
        status: 'read',
        sha256: 'e'.repeat(64),
        captureId: '019a0000-0000-7000-8000-0000000000d2',
      },
    ];
    const outside = {
      alternatives: [
        {
          line: { kind: 'product' as const, key: 'dbcloud' },
          values: [
            {
              name: 'Firebase',
              domain: 'firebase.google.test',
              page: null,
              why: 'Both are backends a team builds an app on.',
              line: null,
              sources: [
                {
                  url: guide,
                  excerpts: [
                    "Firebase builds on Google's NoSQL document database technology with Firestore, while Dbcloud gives you a full PostgreSQL database with all the relational power you'd expect.",
                  ],
                },
              ],
              confidence: 'high' as const,
            },
          ],
        },
      ],
    };
    const kept = checkAlternatives({
      company,
      host: 'dbcloud.example',
      names: new Set(['dbcloud']),
      // Its projects' API hosts are on dbcloud.example.net.
      ownDomains: new Set(['dbcloud.test']),
      answers: outside.alternatives,
      lineNames: new Map(),
      pages: await service.outsidePages({ urls: [guide], documents }),
    });

    const google: Candidate = {
      entity: { kind: 'competitor', key: 'google.com' },
      attribute: 'name',
      value: { text: 'Google' },
      link: null,
      source: {
        kind: 'capture',
        captureId: '019a0000-0000-7000-8000-0000000000d1',
        url: guide,
        origin: 'model',
        excerpt: { text: 'Google', located: true },
      },
    };

    const verified = await service.verifyCompetitors({
      candidates: [google, ...kept.candidates],
      documents,
      sites: alternativeSites(outside, company),
    });

    expect(kept.dropped).toEqual([]);
    expect(verified.domains).toEqual(['firebase.google.test']);
    expect(verified.homepageNames).toEqual([
      { domain: 'firebase.google.test', names: ['Firebase'] },
    ]);
  });

  // copilot.github-com.test redirects to github.com/features/copilot (synthetic),
  // a page of GitHub's own site that names GitHub
  // Copilot. Fails if someone keys a sub-domain that redirected away by
  // that sub-domain: it is not where the product lives, and GitHub's own
  // checks (its homepage, its maker page) decide it.
  it('does not key a product by a sub-domain that redirected to its maker', async () => {
    const body = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/github-copilot-trimmed.html',
        import.meta.url,
      ),
    );
    const store = {
      profileId: 'readiness',
      read: () => Promise.resolve([body]),
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          entity: { kind: 'competitor', key: 'copilot.github-com.test' },
          attribute: 'name',
          value: { text: 'GitHub Copilot' },
          link: null,
          source: {
            kind: 'research',
            captureId: '019a0000-0000-7000-8000-0000000000e1',
            url: 'https://www.buildrunner.test/',
            provider: 'parallel',
            confidence: 'high',
            excerpt: { text: 'GitHub Copilot', located: true },
          },
        },
      ],
      documents: [
        {
          source: 'public',
          url: 'https://copilot.github-com.test/',
          finalUrl: 'https://github.com/features/copilot',
          kind: 'competitor_homepage',
          status: 'read',
          sha256: 'f'.repeat(64),
          captureId: '019a0000-0000-7000-8000-0000000000e2',
        },
      ],
      sites: [
        {
          key: 'copilot.github-com.test',
          domain: 'github.com',
          host: 'copilot.github-com.test',
          page: null,
        },
      ],
    });

    expect(verified.domains).toEqual([]);
  });

  // GitHub-hosted runners given with github.com/features/actions as its maker
  // page (synthetic; it names the runners), read before
  // github.com's homepage, which does not. Fails if someone lets any page on
  // the maker's host stand for its homepage: the maker page would verify the
  // runners as github.com and merge them with every GitHub product.
  it("never takes another page of the maker's site for its homepage", async () => {
    const fixture = (file: string) =>
      readFileSync(
        new URL(`../../../fixtures/brand-vaults/${file}`, import.meta.url),
      );
    const bodies = new Map([
      ['a'.repeat(64), fixture('github-actions-features-trimmed.html')],
      ['b'.repeat(64), fixture('github-homepage-trimmed.html')],
    ]);
    const store = {
      profileId: 'readiness',
      read: ({ blobKey }: { blobKey: string }) => {
        const body = [...bodies].find(([sha]) => String(blobKey).endsWith(sha));
        if (body === undefined) throw new Error(`no capture at ${blobKey}`);
        return Promise.resolve([body[1]]);
      },
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const page = 'https://github.com/features/actions';
    const key = 'github.com/features/actions';
    const document = (
      url: string,
      kind: string,
      sha: string,
      captureId: string,
    ): RoundDocument => ({
      source: 'public',
      url,
      finalUrl: url,
      kind,
      status: 'read',
      sha256: sha.repeat(64),
      captureId,
    });

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          entity: { kind: 'competitor', key },
          attribute: 'name',
          value: { text: 'GitHub-hosted runners' },
          link: null,
          source: {
            kind: 'research',
            captureId: '019a0000-0000-7000-8000-0000000000f1',
            url: 'https://www.buildrunner.test/',
            provider: 'parallel',
            confidence: 'high',
            excerpt: { text: 'GitHub-hosted runners', located: true },
          },
        },
      ],
      documents: [
        document(
          page,
          'competitor_page',
          'a',
          '019a0000-0000-7000-8000-0000000000f2',
        ),
        document(
          'https://github.com/',
          'competitor_homepage',
          'b',
          '019a0000-0000-7000-8000-0000000000f3',
        ),
      ],
      sites: [{ key, domain: 'github.com', host: null, page }],
    });

    expect(verified.domains).toEqual([key]);
    expect(verified.rekeyed).toEqual([]);
  });

  // Parallel named Nimbus as a product line, "Nimbus GitHub Actions
  // runners" (pro run of 2026-11-20); nimbus.test's homepage (synthetic)
  // says "Nimbus", never that phrase. Fails if someone
  // requires the whole product-line name on the homepage: a real competitor
  // is dropped as unverified.
  it("verifies a product line by its first word when that is the domain's name", async () => {
    const body = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/nimbus-homepage-trimmed.html',
        import.meta.url,
      ),
    );
    const store = {
      profileId: 'readiness',
      read: () => Promise.resolve([body]),
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          entity: { kind: 'competitor', key: 'nimbus.test' },
          attribute: 'name',
          value: { text: 'Nimbus GitHub Actions runners' },
          link: null,
          source: {
            kind: 'research',
            captureId: '019a0000-0000-7000-8000-0000000000a9',
            url: 'https://corvane.test/buildrunner-alternatives',
            provider: 'parallel',
            confidence: 'high',
            excerpt: { text: 'Nimbus', located: true },
          },
        },
      ],
      documents: [
        {
          source: 'public',
          url: 'https://nimbus.test/',
          finalUrl: 'https://nimbus.test/',
          kind: 'competitor_homepage',
          status: 'read',
          sha256: '9'.repeat(64),
          captureId: '019a0000-0000-7000-8000-0000000000aa',
        },
      ],
    });

    expect(verified.domains).toEqual(['nimbus.test']);
  });

  // Parallel's name with its maker's in front ("GitHub hosted runners")
  // and its docs page; github.com's homepage (2026-11-20, trimmed) says
  // "GitHub". Fails if someone lets the maker's name verify a product given
  // with its own page: it would be keyed github.com, merged with every other
  // GitHub product.
  it("never verifies a product apart from its maker by the maker's name", async () => {
    const fixture = (file: string) =>
      readFileSync(
        new URL(`../../../fixtures/brand-vaults/${file}`, import.meta.url),
      );
    const bodies = new Map([
      ['b'.repeat(64), fixture('github-homepage-trimmed.html')],
      ['c'.repeat(64), fixture('github-hosted-runners-trimmed.html')],
    ]);
    const store = {
      profileId: 'readiness',
      read: ({ blobKey }: { blobKey: string }) => {
        const body = [...bodies].find(([sha]) => String(blobKey).endsWith(sha));
        if (body === undefined) throw new Error(`no capture at ${blobKey}`);
        return Promise.resolve([body[1]]);
      },
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const page =
      'https://docs.github.com/en/actions/concepts/runners/github-hosted-runners';
    const key =
      'docs.github.com/en/actions/concepts/runners/github-hosted-runners';
    const read = (
      url: string,
      kind: string,
      sha: string,
      captureId: string,
    ): RoundDocument => ({
      source: 'public',
      url,
      finalUrl: url,
      kind,
      status: 'read',
      sha256: sha.repeat(64),
      captureId,
    });

    const verified = await service.verifyCompetitors({
      candidates: [
        {
          entity: { kind: 'competitor', key },
          attribute: 'name',
          value: { text: 'GitHub hosted runners' },
          link: null,
          source: {
            kind: 'research',
            captureId: '019a0000-0000-7000-8000-0000000000b1',
            url: 'https://www.buildrunner.test/',
            provider: 'parallel',
            confidence: 'high',
            excerpt: { text: 'GitHub hosted runners', located: true },
          },
        },
      ],
      documents: [
        read(
          'https://github.com/',
          'competitor_homepage',
          'b',
          '019a0000-0000-7000-8000-0000000000b2',
        ),
        read(
          page,
          'competitor_page',
          'c',
          '019a0000-0000-7000-8000-0000000000b3',
        ),
      ],
      sites: [{ key, domain: 'github.com', host: null, page }],
    });

    // The docs page writes "GitHub-hosted runners", so this spelling is not
    // verified at all: dropped, never merged into github.com.
    expect(verified.domains).toEqual([]);
  });

  // Buildrunner's own homepage names GitHub Actions; outside research gives
  // GitHub-hosted runners with its docs page. github.com's homepage (synthetic)
  // names "GitHub Actions" and not the runners. Fails if
  // someone verifies them together by their maker's domain again: the
  // homepage naming GitHub Actions would merge the runners into github.com
  // and its own page would never be read.
  it('verifies a maker page alternative on its own name, beside another product of its maker', async () => {
    const fixture = (file: string) =>
      readFileSync(
        new URL(`../../../fixtures/brand-vaults/${file}`, import.meta.url),
      );
    const bodies = new Map([
      ['a'.repeat(64), fixture('buildrunner-homepage-trimmed.html')],
      ['b'.repeat(64), fixture('github-homepage-trimmed.html')],
      ['c'.repeat(64), fixture('github-hosted-runners-trimmed.html')],
    ]);
    const store = {
      profileId: 'readiness',
      read: ({ blobKey }: { blobKey: string }) => {
        const body = [...bodies].find(([sha]) => String(blobKey).endsWith(sha));
        if (body === undefined) throw new Error(`no capture at ${blobKey}`);
        return Promise.resolve([body[1]]);
      },
    } as unknown as BlobStore;
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });
    const company = { name: 'Buildrunner', domain: 'buildrunner.test' };
    const home = 'https://www.buildrunner.test/';
    const docs =
      'https://docs.github.com/en/actions/concepts/runners/github-hosted-runners';
    const read = (
      url: string,
      kind: string,
      sha: string,
      captureId: string,
    ): RoundDocument => ({
      source: 'public',
      url,
      finalUrl: url,
      kind,
      status: 'read',
      sha256: sha.repeat(64),
      captureId,
    });
    const documents = [
      read(home, 'homepage', 'a', '019a0000-0000-7000-8000-0000000000a1'),
      read(
        'https://github.com/',
        'competitor_homepage',
        'b',
        '019a0000-0000-7000-8000-0000000000a2',
      ),
      read(
        docs,
        'competitor_page',
        'c',
        '019a0000-0000-7000-8000-0000000000a3',
      ),
    ];
    const outside = {
      alternatives: [
        {
          line: { kind: 'product' as const, key: 'buildrunner-runners' },
          values: [
            {
              name: 'GitHub-hosted runners',
              domain: 'github.com',
              page: docs,
              why: 'Buildrunner replaces GitHub-hosted runners at less cost.',
              line: null,
              sources: [
                {
                  url: home,
                  excerpts: [
                    'A dead simple, drop-in replacement that costs 60% less than GitHub runners:',
                  ],
                },
              ],
              confidence: 'high' as const,
            },
          ],
        },
      ],
    };
    const pages = await service.outsidePages({ urls: [home], documents });
    const kept = checkAlternatives({
      company,
      host: 'buildrunner.test',
      names: new Set(['buildrunner']),
      ownDomains: new Set(),
      answers: outside.alternatives,
      lineNames: new Map(),
      pages,
    });
    // The company's own homepage names GitHub Actions as a competitor.
    const fromOwnPage: Candidate = {
      entity: { kind: 'competitor', key: 'github.com' },
      attribute: 'name',
      value: { text: 'GitHub Actions' },
      link: null,
      source: {
        kind: 'capture',
        captureId: '019a0000-0000-7000-8000-0000000000a1',
        url: home,
        origin: 'model',
        excerpt: { text: 'GitHub Actions', located: true },
      },
    };

    const verified = await service.verifyCompetitors({
      candidates: [fromOwnPage, ...kept.candidates],
      documents,
      sites: alternativeSites(outside, company),
    });

    const runners =
      'docs.github.com/en/actions/concepts/runners/github-hosted-runners';
    expect(kept.dropped).toEqual([]);
    expect(verified.domains).toEqual(['github.com', runners]);
    expect(verified.homepageNames).toEqual([
      { domain: 'github.com', names: ['GitHub Actions'] },
      { domain: runners, names: ['GitHub-hosted runners'] },
    ]);
    expect(verified.rekeyed).toEqual([]);
  });
});

describe('discover', () => {
  // Buildrunner's prod run (2026-11-07) searched npm for "Buildrunner" and
  // "buildrunner.test": 77 strangers' registry pages, 378 rejected facts.
  // Packages come only from the company's own pages, its llms.txt and its
  // GitHub org (decided 2026-11-07). Fails if someone adds the registry
  // search by name or domain back to round 1.
  it("asks npm nothing by the company's name or domain", async () => {
    const llms = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/buildrunner-llms.txt',
        import.meta.url,
      ),
    );
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store: {
        profileId: 'readiness',
        read: () => Promise.resolve([llms]),
      } as unknown as BlobStore,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });

    const urls = await service.discover(SCOPE, {
      company: { name: 'Buildrunner', domain: 'buildrunner.test' },
      documents: [
        {
          source: 'public',
          url: 'https://docs.buildrunner.test/llms.txt',
          finalUrl: 'https://docs.buildrunner.test/llms.txt',
          kind: 'llms_txt',
          status: 'read',
          sha256: 'b'.repeat(64),
          captureId: '019a0000-0000-7000-8000-0000000000b1',
        },
      ],
      alreadyAsked: [],
      extra: [],
      unparsable: () => undefined,
    });

    // The llms.txt's pages are not asked for: they are read only when a
    // top job cites them (research redesign R5).
    expect(urls).not.toContainEqual(
      expect.objectContaining({
        url: 'https://docs.buildrunner.test/introduction/quickstart.md',
      }),
    );
    expect(
      urls.filter(({ url }) => url.startsWith('https://registry.npmjs.org/')),
    ).toEqual([]);
  });

  // Parcelbox's /sitemap.xml as it serves it (2026-11-08): an index of three
  // country sitemaps at /sitemap.xml/dk, /se and /no. The local first fill
  // read none of them, so none of its 42 pages was ever considered. Fails if
  // someone filters an index's entries as pages again, or asks for them as
  // pages.
  it('asks for every sitemap a sitemap index lists, as a sitemap', async () => {
    const index = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/parcelbox-sitemap-index.xml',
        import.meta.url,
      ),
    );
    const service = createResearchService({
      database: {} as DatabaseRuntime['db'],
      store: {
        profileId: 'readiness',
        read: () => Promise.resolve([index]),
      } as unknown as BlobStore,
      findGithubInstallation: () => Promise.resolve(undefined),
      wikidata: { companyItems: () => Promise.resolve(null) },
      addresses: { addressesOf: () => Promise.resolve([]) },
    });

    const urls = await service.discover(SCOPE, {
      company: { name: 'Parcelbox', domain: 'parcelbox-com.test' },
      documents: [
        {
          source: 'public',
          url: 'https://parcelbox-com.test/sitemap.xml',
          finalUrl: 'https://parcelbox-com.test/sitemap.xml',
          kind: 'sitemap',
          status: 'read',
          sha256: 'f'.repeat(64),
          captureId: '019a0000-0000-7000-8000-0000000000b2',
        },
      ],
      alreadyAsked: [],
      extra: [],
      unparsable: () => undefined,
    });

    expect(urls).toEqual([
      { url: 'https://parcelbox-com.test/sitemap.xml/dk', kind: 'sitemap' },
      { url: 'https://parcelbox-com.test/sitemap.xml/se', kind: 'sitemap' },
      { url: 'https://parcelbox-com.test/sitemap.xml/no', kind: 'sitemap' },
    ]);
  });
});

describe('parseTrigger', () => {
  // Fails if someone returns the parsed event as the scope again: the scope
  // is spread into version.published and research.ended, both strict, so
  // generation refused every version a failed known-good run published
  // (2026-11-18).
  it.each([
    {
      name: KNOWN_GOOD_FAILED,
      data: {
        schemaVersion: 1,
        ...SCOPE,
        versionId: '019a0000-0000-7000-8000-0000000000c1',
        capabilityKey: 'send-email',
        surface: 'api',
        operation: 'POST /emails',
        status: 422,
      },
    },
    {
      name: CONNECTION_COMPLETED,
      data: { schemaVersion: 1, ...SCOPE, provider: 'github' },
    },
  ])('keeps only the org and workspace from $name', (event) => {
    expect(parseTrigger(event).scope).toStrictEqual(SCOPE);
  });

  // Fails if someone drops `citedHosts` on the way into run feedback: it is
  // optional, so a lost field would read as "no site cited" and several
  // same-named competitors would get no credit. An event sent before judging
  // read the sites names none.
  it.each([
    {
      sent: { citedHosts: ['agentcheck-dev.test'] },
      read: ['agentcheck-dev.test'],
    },
    { sent: {}, read: [] },
  ])('reads run feedback’s cited sites: $read', ({ sent, read }) => {
    const parsed = parseTrigger({
      name: 'brand-vault/research.requested',
      data: {
        schemaVersion: 1,
        ...SCOPE,
        trigger: 'run_feedback',
        name: 'AgentCheck',
        simulationRunId: '019a0000-0000-7000-8000-0000000000e1',
        ...sent,
      },
    });
    expect(parsed.runFeedback?.citedHosts).toStrictEqual(read);
  });
});

describe('importanceOrder', () => {
  // Fails if someone drops the order: the homepage first, then pages as
  // found (llms.txt and navigation order), blog posts last. Nothing dropped.
  it('asks the homepage first and blog posts last, keeping the order found between', () => {
    const job = (url: string, kind: string) => ({
      point: 'cli-command' as const,
      sha256: url,
      document: { ...homepage, url, finalUrl: url, kind },
    });
    const found = [
      job('https://mailer.test/blog/new-email', 'page'),
      job('https://mailer.test/docs/send-with-nodejs.md', 'page'),
      job('https://mailer.test/', 'homepage'),
      job('https://mailer.test/pricing.md', 'page'),
    ];

    expect(importanceOrder(found).map(({ document }) => document.url)).toEqual([
      'https://mailer.test/',
      'https://mailer.test/docs/send-with-nodejs.md',
      'https://mailer.test/pricing.md',
      'https://mailer.test/blog/new-email',
    ]);
  });
});

describe('pageTextOf', () => {
  // Keep the heading and paragraph while dropping markup and Next.js data.
  it('reads an HTML page as Markdown, without its scripts', () => {
    const html = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/mailer-broadcasts-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );

    const text = pageTextOf(html);

    expect(text).toContain('# Send emails');
    expect(text).toContain(
      'Select the subscribers who should receive this issue.',
    );
    expect(text).not.toMatch(/<\/?[a-z]/u);
    expect(text).not.toContain('__next_f');
  });

  // Parcelbox's homepage as the local first fill read it (2026-11-08),
  // trimmed of its scripts and logo paths: a language picker whose only
  // words are "English", and the company's name only in its <title>. Without
  // the title the homepage questions read "* English" and the company was
  // stored with no name. Fails if someone drops the title from the text again.
  it("puts an HTML page's title first, where a homepage may hold its only name", () => {
    const html = readFileSync(
      new URL(
        '../../../fixtures/brand-vaults/parcelbox-homepage-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );

    const text = pageTextOf(html);

    expect(text.split('\n')[0]).toBe('Parcelbox ♥ Okrånglig frakt');
    expect(text).toContain('English');
  });

  it('leaves a Markdown page as it is', () => {
    expect(pageTextOf('# Pricing\n\n| Plan | Price |')).toBe(
      '# Pricing\n\n| Plan | Price |',
    );
  });
});

describe('extractionStep', () => {
  // Card 20 (2026-11-04): a page whose question fails after its retries ends
  // only that question of that page, by name. Mailer's live first fill met
  // 209 rate-limit answers. Each case is the provider error the adapter
  // throws, turned into its class, as Inngest hands it back once the step's
  // retries run out. Fails if someone stops naming a class (the run then
  // fails for one page) or drops the report.
  it.each([
    { status: 429, retriable: true, failure: 'rate_limited' },
    { status: 529, retriable: true, failure: 'overloaded' },
    { status: undefined, retriable: true, failure: 'timed_out' },
    { status: 400, retriable: false, failure: 'refused' },
  ] as const)(
    'ends only the question when the provider answered $status: $failure',
    async ({ status, retriable, failure }) => {
      const provider = new ModelProviderError(
        'anthropic',
        retriable,
        `Anthropic answered ${String(status)}`,
        null,
        status === undefined ? {} : { status },
      );
      const thrown = extractionFailure(provider, 'extract:job:abc');
      const exhausted = new StepError('extract:job:abc', {
        name: thrown.name,
        message: thrown.message,
      });
      const reported: string[] = [];

      const outcome = await extractionStep(
        () => Promise.reject(exhausted),
        (_error, what) => reported.push(what),
      );

      expect(outcome).toEqual({ kind: 'failed', failure });
      expect(reported).toEqual([failure]);
    },
  );

  // Fails if someone catches every step failure: a 500 is none of the four,
  // and it still ends the run, as any unknown failure does.
  it('lets any other failure throw', async () => {
    const provider = new ModelProviderError(
      'anthropic',
      true,
      'Anthropic answered 500',
      null,
      { status: 500 },
    );
    const thrown = extractionFailure(provider, 'extract:job:abc');
    const exhausted = new StepError('extract:job:abc', {
      name: thrown.name,
      message: thrown.message,
    });

    await expect(
      extractionStep(
        () => Promise.reject(exhausted),
        () => undefined,
      ),
    ).rejects.toBe(exhausted);
  });
});
