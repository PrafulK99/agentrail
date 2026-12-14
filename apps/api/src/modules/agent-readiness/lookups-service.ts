import {
  companyPackage,
  failedLookups,
  type SiteEvidence,
} from '@agentrail/agent-readiness';
import { blobKey, type BlobStore } from '@agentrail/blob-storage';
import {
  readinessLookupsSchema,
  type ReadinessLookupSources,
  type ReadinessLookups,
  type ReadinessProductTerm,
} from '@agentrail/contracts';
import {
  domainWithoutSuffix,
  registrableDomain,
} from '@agentrail/contracts/registrable-domain';

import {
  LookupNotSearchableError,
  LookupProviderError,
  ProductTermError,
  type AskedLookupSource,
  type LookupAnswer,
  type LookupQuery,
  type LookupSubject,
  type ProductTermWriter,
} from '../../ports/readiness-lookups.js';
import { PRODUCT_TERM_PROMPT } from '../../prompts/readiness-product-term/prompt.js';
import { readEvidence, storeOnce } from './evidence-store.js';
import { modelOf, type Routed } from './model-route.js';
import { LOOKUPS_FILE, lookupSourceFile } from './scan-policy.js';
import { ReadinessSettingNotSetError } from './setting-not-set-error.js';

/**
 * Looking the company up outside its own site, before it is scored: one
 * source at a time, each answer or failure stored beside the evidence as it
 * is had, then all of them written into one lookups file, so scoring the
 * scan again reads the same ones.
 */

/** The sources a scan asks, in the order the job asks them. */
export const ASKED_LOOKUP_SOURCES: readonly AskedLookupSource[] = [
  'brand-search',
  'developer-search',
  'tools-search',
  'wikipedia',
  'wikidata',
  'npm',
  'pypi',
  'pypi-mcp',
  'homebrew',
  'mcp-registry',
  'skills-sh',
  'agentid-directory',
];

/**
 * The sources that offer no interface a scan may search, as the one
 * confirming request to each found on 2026-10-11, and GitHub, whose code
 * search needs a signed-in caller. Each is recorded failed, so the checks
 * that need it say why they could not be checked.
 */
const UNAVAILABLE = {
  go: {
    status: 'failed',
    cause:
      'Go modules cannot be searched by company name: the module proxy answers only for a known module path, and pkg.go.dev answers searches only as web pages',
  },
  'mcp-so': {
    status: 'failed',
    cause: 'mcp.so offers no interface to search: it answers only web pages',
  },
  'chatgpt-apps': {
    status: 'failed',
    cause:
      'the ChatGPT app directory offers no public interface: it answers a request with a browser challenge (HTTP 403)',
  },
  github: {
    status: 'failed',
    cause: "GitHub's code search needs sign-in, which a scan does not use",
  },
} as const satisfies Partial<ReadinessLookupSources>;

/** Why a source failed, as the check's sentence shows it. */
export const LOOKUP_UNAVAILABLE_CAUSE =
  'this lookup is not available right now';

/** Why the product term is unanswered, in our own words. */
const PRODUCT_TERM_UNWRITTEN_CAUSE =
  "the company's main product could not be named right now";

/** A source's stored outcome, and the failure behind a failed one, for the job to log and report. */
export interface LookupOutcome<S extends AskedLookupSource> {
  // A source older stored lookups lack is optional there; a scan always asks it.
  readonly answer: NonNullable<ReadinessLookupSources[S]>;
  readonly error: LookupProviderError | ReadinessSettingNotSetError | null;
}

/** The product term's outcome, and the failure behind an unanswered one. */
export interface ProductTermOutcome {
  readonly answer: ReadinessProductTerm;
  readonly error: ProductTermError | ReadinessSettingNotSetError | null;
}

/** A source a scan asks, `npm-bin` included: each one's outcome is stored. */
export type StoredLookupSource = AskedLookupSource | 'npm-bin';

/** One stored source's outcome. */
export type StoredLookupAnswer<S extends StoredLookupSource> = NonNullable<
  ReadinessLookupSources[S]
>;

/** Each source's adapter, or the setting it needs, which is not set. */
export type LookupSourceSettings = {
  readonly [S in AskedLookupSource]:
    | ((query: LookupQuery) => Promise<LookupAnswer<S>>)
    | { readonly notSet: string };
} & {
  /** One npm package's commands, for each package the company publishes. */
  readonly 'npm-bin':
    | ((name: string) => Promise<LookupAnswer<'npm-bin'>['packages'][number]>)
    | { readonly notSet: string };
};

export interface ReadinessLookupsService {
  /**
   * Who the scan's website belongs to, from its host's registrable domain
   * (`stripe.com` for `docs.stripe.com`); a cause instead when the host
   * names no company (an IP address).
   */
  subject(
    site: string,
  ): { readonly subject: LookupSubject } | { readonly cause: string };
  /**
   * The company's main product term for the brand search, written by a
   * model from the homepage's title and text, or none when the page names no
   * product. Asked nothing when the homepage could not be read. A provider
   * failure follows `look`'s rule.
   */
  productTerm(
    subject: LookupSubject,
    evidence: SiteEvidence,
    lastAttempt: boolean,
  ): Promise<ProductTermOutcome>;
  /**
   * One source. A provider failure no retry can fix -- or a retriable one on
   * the job's last attempt -- comes back as the source failed, in our own
   * words, with the failure; a retriable one before that is thrown, for the
   * job to ask again. Anything else is thrown.
   */
  look<S extends AskedLookupSource>(
    source: S,
    query: LookupQuery,
    lastAttempt: boolean,
  ): Promise<LookupOutcome<S>>;
  /**
   * The commands each npm package the company publishes installs, read one
   * package at a time after npm's search; failed, saying so, when the search
   * failed. A provider failure follows `look`'s rule.
   */
  npmBins(
    query: LookupQuery,
    npm: StoredLookupAnswer<'npm'>,
    lastAttempt: boolean,
  ): Promise<{
    readonly answer: ReadinessLookupSources['npm-bin'];
    readonly error: LookupProviderError | ReadinessSettingNotSetError | null;
  }>;
  /**
   * Stores one source's outcome beside the scan's evidence. Storing it again
   * with the same content is no change; with other content it throws.
   */
  keep<S extends StoredLookupSource>(
    prefix: string,
    source: S,
    answer: StoredLookupAnswer<S>,
  ): Promise<void>;
  /** Whether a source's outcome is already stored for the scan. */
  isKept(prefix: string, source: StoredLookupSource): Promise<boolean>;
  /**
   * Whether the scan's lookups file is already stored: a run that wrote it
   * before its steps were renamed replays the new ones, and must neither ask
   * the sources again nor store a different file.
   */
  isWritten(prefix: string): Promise<boolean>;
  /** A source's stored outcome; one not stored is our bug, and throws. */
  kept<S extends StoredLookupSource>(
    prefix: string,
    source: S,
  ): Promise<StoredLookupAnswer<S>>;
  /** Every source's outcome, with the ones no scan can ask. */
  assemble(
    subject: LookupSubject,
    productTerm: ReadinessProductTerm | null,
    answers: Partial<{
      [S in StoredLookupSource]: StoredLookupAnswer<S>;
    }>,
  ): ReadinessLookups;
  /** Every source failed with one cause, when the website names no company. */
  unanswered(site: string, cause: string): ReadinessLookups;
  /**
   * The lookups for the scan's website, stored: every source's stored
   * outcome, or the one cause when its host names no company.
   */
  write(
    prefix: string,
    site: string,
    productTerm: ReadinessProductTerm | null,
  ): Promise<void>;
}

/** A job's answers lacked a source it asks: our bug. */
export class LookupsIncompleteError extends Error {
  override readonly name = 'LookupsIncompleteError';
}

export function createReadinessLookupsService(deps: {
  /** Opened once, on first use. */
  readonly store: Promise<BlobStore>;
  readonly sources: LookupSourceSettings;
  /** The product-term prompt's route (`provider:model`), and its writer. */
  readonly productTerm: {
    readonly model: string;
    readonly writer: Routed<ProductTermWriter>;
  };
}): ReadinessLookupsService {
  const isStored = async (key: string) => {
    const store = await deps.store;
    const found = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: blobKey(key),
    });
    return found.state === 'available';
  };
  const service: ReadinessLookupsService = {
    subject(site) {
      // Private suffixes count: a site on a platform's host (`acme.example.com`)
      // is the company `acme`, not the platform.
      const domain = registrableDomain(site, { privateSuffixes: true });
      const brand = domainWithoutSuffix(site, { privateSuffixes: true });
      if (!domain || !brand)
        return {
          cause: `the website's host ${site} names no company to look up`,
        };
      return { subject: { domain, brand } };
    },

    async productTerm(subject, evidence, lastAttempt) {
      if (!evidence.homepage.readable)
        return {
          answer: { status: 'unanswered', cause: evidence.homepage.cause },
          error: null,
        };
      const { writer, model } = deps.productTerm;
      if ('notSet' in writer)
        return {
          answer: { status: 'unanswered', cause: PRODUCT_TERM_UNWRITTEN_CAUSE },
          error: new ReadinessSettingNotSetError(
            'Writing the readiness product term',
            writer.notSet,
          ),
        };
      const prompt = `${PRODUCT_TERM_PROMPT.id}@${String(PRODUCT_TERM_PROMPT.version)}`;
      try {
        const { term } = await writer.write(modelOf(model), {
          company: subject.brand,
          title: evidence.homepage.title,
          text: evidence.homepage.text,
        });
        return {
          answer: term?.trim()
            ? { status: 'written', term: term.trim(), model, question: prompt }
            : { status: 'none', model, question: prompt },
          error: null,
        };
      } catch (error: unknown) {
        if (!(error instanceof ProductTermError)) throw error;
        if (error.retriable && !lastAttempt) throw error;
        return {
          answer: { status: 'unanswered', cause: PRODUCT_TERM_UNWRITTEN_CAUSE },
          error,
        };
      }
    },

    async look(source, query, lastAttempt) {
      const setting = deps.sources[source];
      if (typeof setting !== 'function')
        return {
          answer: { status: 'failed', cause: LOOKUP_UNAVAILABLE_CAUSE },
          error: new ReadinessSettingNotSetError(
            `Looking the company up on ${source}`,
            setting.notSet,
          ),
        };
      try {
        return {
          answer: { status: 'answered', answer: await setting(query) },
          error: null,
        } as LookupOutcome<typeof source>;
      } catch (error: unknown) {
        // The source cannot be searched for this company: its cause, and no
        // failure, as nothing failed.
        if (error instanceof LookupNotSearchableError)
          return {
            answer: { status: 'failed', cause: error.sentence },
            error: null,
          };
        if (!(error instanceof LookupProviderError)) throw error;
        if (error.retriable && !lastAttempt) throw error;
        return {
          answer: { status: 'failed', cause: LOOKUP_UNAVAILABLE_CAUSE },
          error,
        };
      }
    },

    async npmBins(query, npm, lastAttempt) {
      if (npm.status !== 'answered')
        return {
          answer:
            npm.status === 'failed'
              ? {
                  status: 'failed',
                  cause: "npm's search failed, so no package was read",
                }
              : // npm was never asked, so neither are its packages' commands.
                npm,
          error: null,
        };
      const read = deps.sources['npm-bin'];
      if (typeof read !== 'function')
        return {
          answer: { status: 'failed', cause: LOOKUP_UNAVAILABLE_CAUSE },
          error: new ReadinessSettingNotSetError(
            "Reading npm's package commands",
            read.notSet,
          ),
        };
      const owned = npm.answer.packages.filter((pkg) =>
        companyPackage(pkg, query),
      );
      try {
        const packages = [];
        for (const pkg of owned) packages.push(await read(pkg.name));
        return {
          answer: { status: 'answered', answer: { packages } },
          error: null,
        };
      } catch (error: unknown) {
        if (!(error instanceof LookupProviderError)) throw error;
        if (error.retriable && !lastAttempt) throw error;
        return {
          answer: { status: 'failed', cause: LOOKUP_UNAVAILABLE_CAUSE },
          error,
        };
      }
    },

    async keep(prefix, source, answer) {
      await storeOnce(
        await deps.store,
        prefix + lookupSourceFile(source),
        Buffer.from(JSON.stringify(answer), 'utf8'),
      );
    },

    async isKept(prefix, source) {
      return isStored(prefix + lookupSourceFile(source));
    },

    async isWritten(prefix) {
      return isStored(prefix + LOOKUPS_FILE);
    },

    async kept(prefix, source) {
      const text = await readEvidence(
        await deps.store,
        prefix + lookupSourceFile(source),
      );
      return readinessLookupsSchema.shape.sources.shape[source].parse(
        JSON.parse(text),
      ) as StoredLookupAnswer<typeof source>;
    },

    assemble(subject, productTerm, answers) {
      if (!productTerm)
        throw new LookupsIncompleteError('the product term was not asked');
      const sources = { ...UNAVAILABLE } as Record<string, unknown>;
      for (const source of [...ASKED_LOOKUP_SOURCES, 'npm-bin'] as const) {
        const answer = answers[source];
        if (!answer)
          throw new LookupsIncompleteError(
            `the ${source} lookup was not asked`,
          );
        sources[source] = answer;
      }
      return {
        version: 1,
        subject,
        productTerm,
        sources: sources as ReadinessLookups['sources'],
      };
    },

    unanswered(site, cause) {
      return failedLookups({ domain: site, brand: site }, cause);
    },

    async write(prefix, site, productTerm) {
      const found = service.subject(site);
      let lookups: ReadinessLookups;
      if ('subject' in found) {
        const sources = [...ASKED_LOOKUP_SOURCES, 'npm-bin'] as const;
        const stored = await Promise.all(
          sources.map((source) => service.kept(prefix, source)),
        );
        const answers = Object.fromEntries(
          sources.map((source, i) => [source, stored[i]]),
        );
        lookups = service.assemble(found.subject, productTerm, answers);
      } else lookups = service.unanswered(site, found.cause);
      await storeOnce(
        await deps.store,
        prefix + LOOKUPS_FILE,
        Buffer.from(JSON.stringify(lookups), 'utf8'),
      );
    },
  };
  return service;
}
