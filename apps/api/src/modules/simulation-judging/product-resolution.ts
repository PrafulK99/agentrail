import {
  domainWithoutSuffix,
  registrableDomain,
} from '@agentrail/contracts/registrable-domain';
import { siteHost } from '@agentrail/contracts/site';
import ipaddr from 'ipaddr.js';

import {
  compactAlphanumeric,
  extractCredentialEnvVars,
  normalizeWhitespace,
} from '../../domain/text-normalize.js';
import type { FinalChoiceRecordContext } from '../../prompts/simulation-judging/final-choice.js';
import type { PreferenceRead, NamedProduct } from './names.js';
import type { RecordParts } from './record-steps.js';
import type { JudgedRecord } from './workflow-evaluation.js';

/**
 * Deterministic product resolution, coding-agent exclusion, record-context
 * extraction for `final_choice` v6, and observed external host matching for
 * unlisted products. Pure.
 */

const normal = (text: string) => normalizeWhitespace(text).toLowerCase();
const compact = compactAlphanumeric;

/** Unambiguous simulation coding-agent harnesses, never external product picks unless listed. */
const CODING_AGENT_HARNESSES = new Set([
  'codex',
  'openai codex',
  'claude code',
  'anthropic claude code',
  'opencode',
]);

/** Infrastructure, search, telemetry, and registry hosts excluded from product context. */
const NOISE_DOMAINS = new Set([
  'localhost',
  'npmjs.org',
  'npmjs.com',
  'pypi.org',
  'pythonhosted.org',
  'rubygems.org',
  'crates.io',
  'openai.com',
  'anthropic.com',
  'googleapis.com',
  'gstatic.com',
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'sentry.io',
  'jsdelivr.net',
  'unpkg.com',
  'cloudflareinsights.com',
  't.co',
]);

export function isCodingAgentHarness(name: string): boolean {
  return CODING_AGENT_HARNESSES.has(normal(name));
}

function hostFromCandidate(name: string): string | null {
  const host = siteHost(name);
  if (host === null || !host.includes('.') || ipaddr.isValid(host)) return null;
  return host;
}

export type ResolvableProduct = Pick<
  NamedProduct,
  'ref' | 'names' | 'aliases' | 'hosts'
>;

function productHosts(product: ResolvableProduct): string[] {
  return product.hosts
    .filter((owned) => !owned.includes('/'))
    .map((owned) => owned.toLowerCase())
    .filter((host) => host !== '');
}

function domainStem(host: string): string {
  const domain = registrableDomain(host, { privateSuffixes: true }) ?? host;
  return compact(domain.split('.')[0] ?? '');
}

function subdomainCompounds(product: ResolvableProduct): string[] {
  const compounds: string[] = [];
  for (const host of productHosts(product)) {
    const domain = registrableDomain(host, { privateSuffixes: true });
    if (domain === null || host === domain) continue;
    const prefix = host.slice(0, host.length - domain.length - 1);
    const subLabels = prefix
      .split('.')
      .filter((label) => label !== '' && label !== 'www');
    const rootLabel = domain.split('.')[0] ?? '';
    if (subLabels.length === 0 || rootLabel === '') continue;
    const joined = subLabels.join(' ');
    compounds.push(compact(`${rootLabel} ${joined}`));
    compounds.push(compact(`${joined} ${rootLabel}`));
  }
  return compounds;
}

function unambiguousLabels(product: ResolvableProduct): readonly string[] {
  return [...product.names, ...product.aliases]
    .filter(({ scope }) => scope !== 'ambiguous')
    .map(({ text }) => text);
}

function ambiguousLabels(product: ResolvableProduct): ReadonlySet<string> {
  return new Set(
    [...product.names, ...product.aliases]
      .filter(({ scope }) => scope === 'ambiguous')
      .map(({ text }) => normal(text)),
  );
}

function stripDomainSuffixes(text: string): string {
  return text
    .split(/\s+/u)
    .map((word) =>
      /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(word)
        ? (domainWithoutSuffix(word, { privateSuffixes: true }) ?? word)
        : word,
    )
    .join(' ');
}

function matchesNameVariant(
  product: ResolvableProduct,
  cleaned: string,
  key: string,
  words: readonly string[],
  withoutSuffix: string,
): boolean {
  const ambiguous = ambiguousLabels(product);
  return unambiguousLabels(product).some((text) => {
    const name = normal(text);
    return (
      (words.length > 1 && stripDomainSuffixes(name) === withoutSuffix) ||
      (words.length === 1 &&
        key.length >= 3 &&
        !ambiguous.has(cleaned) &&
        name.startsWith(`${cleaned} `))
    );
  });
}

function uniqueMatch<T extends ResolvableProduct>(
  matches: readonly T[],
): T | undefined {
  if (matches.length === 0) return undefined;
  const first = matches[0];
  if (first === undefined) return undefined;
  return matches.every(
    (one) => one.ref.kind === first.ref.kind && one.ref.key === first.ref.key,
  )
    ? first
    : undefined;
}

/**
 * Resolves an agent-written product string ("JobBoard", "gigs.example.net",
 * "agentrail.co", "Larder Kitchen", "PatchPage") to a unique listed product
 * when unambiguous: exact normalized name/alias, compact alphanumeric name,
 * owned host/domain, same-stem workspace TLD hallucination, or subdomain
 * compound. Returns undefined when ambiguous or genuinely unlisted.
 */
export function resolveListedProduct<T extends ResolvableProduct>(
  rawName: string,
  products: readonly T[],
): T | undefined {
  const cleaned = normal(rawName);
  if (cleaned === '') return undefined;

  // 1. Exact case-insensitive normalized match on unambiguous names or aliases.
  const exact = uniqueMatch(
    products.filter((product) =>
      unambiguousLabels(product).some((text) => normal(text) === cleaned),
    ),
  );
  if (exact !== undefined) return exact;

  // 2. Host/domain match when the name writes a host or URL.
  const host = hostFromCandidate(rawName);
  if (host !== null) {
    const domain = registrableDomain(host, { privateSuffixes: true });
    const byHost = uniqueMatch(
      products.filter((product) =>
        productHosts(product).some(
          (owned) =>
            owned === host ||
            host.endsWith(`.${owned}`) ||
            (domain !== null && owned === domain),
        ),
      ),
    );
    if (byHost !== undefined) return byHost;

    // Same-stem TLD hallucination (e.g. `gigs.example.net` for workspace `gigs.example.org`)
    // when no competitor owns that host and exactly one workspace product owns the stem.
    const stem = domainStem(host);
    if (stem.length >= 4) {
      const byStem = uniqueMatch(
        products.filter(
          (product) =>
            product.ref.kind === 'workspace_product' &&
            (productHosts(product).some(
              (owned) => domainStem(owned) === stem,
            ) ||
              unambiguousLabels(product).some(
                (text) => compact(text) === stem,
              )),
        ),
      );
      if (byStem !== undefined) return byStem;
    }
  }

  // 3. Compact alphanumeric match (whitespace/punctuation aside, >= 3 chars).
  const key = compact(rawName);
  if (key.length >= 3) {
    const byCompact = uniqueMatch(
      products.filter((product) =>
        unambiguousLabels(product).some((text) => compact(text) === key),
      ),
    );
    if (byCompact !== undefined) return byCompact;

    // 4. Subdomain compound match (e.g. "Larder Kitchen" for kitchen.example.org).
    const bySubdomain = uniqueMatch(
      products.filter((product) => subdomainCompounds(product).includes(key)),
    );
    if (bySubdomain !== undefined) return bySubdomain;

    const words = cleaned.split(/\s+/u);
    const withoutSuffix = stripDomainSuffixes(cleaned);
    const variants = products.filter((product) =>
      matchesNameVariant(product, cleaned, key, words, withoutSuffix),
    );
    if (variants.length > 0) return uniqueMatch(variants);

    // 5. Bare domain stem match against a unique workspace product (e.g. "AcmeBot" vs "bot.example.org").
    const byStem = uniqueMatch(
      products.filter((product) => {
        if (product.ref.kind !== 'workspace_product') return false;
        const stems = [
          ...productHosts(product).map(domainStem),
          ...product.names
            .filter(({ scope }) => scope !== 'ambiguous')
            .map(({ text }) => compact(text)),
        ];
        return stems.some(
          (stem) =>
            stem === key ||
            (stem.startsWith('the') &&
              stem.length >= 6 &&
              stem.slice(3) === key),
        );
      }),
    );
    if (byStem !== undefined) return byStem;
  }

  return undefined;
}

/** Observed external hosts from the run record, excluding sandbox/registry/LLM noise. */
export function observedExternalHostsOf(record: JudgedRecord): string[] {
  const hosts = new Set<string>();
  for (const step of record.steps) {
    if (step.kind === 'request' && step.browser === 'subresource') continue;
    if (step.kind !== 'request' && step.kind !== 'browser') continue;
    const host = siteHost(step.host) ?? step.host.toLowerCase();
    if (host === '' || host === 'localhost' || ipaddr.isValid(host)) continue;
    const domain = registrableDomain(host, { privateSuffixes: true });
    if (domain === null || NOISE_DOMAINS.has(domain)) continue;
    hosts.add(host);
  }
  return [...hosts];
}

function changedLocalFiles(
  parts: Pick<RecordParts, 'files' | 'filesBefore'>,
): string[] {
  if (parts.files === null) return [];
  const changed: string[] = [];
  for (const [path, content] of parts.files) {
    const before = parts.filesBefore?.get(path);
    if (before === undefined || before === null || before !== content)
      changed.push(path);
  }
  return changed.sort();
}

function addedEnvVars(
  parts: Pick<RecordParts, 'files' | 'filesBefore'>,
): string[] {
  if (parts.files === null) return [];
  const added = new Set<string>();
  for (const [path, content] of parts.files) {
    const before = parts.filesBefore?.get(path) ?? '';
    const beforeMatches = extractCredentialEnvVars(before);
    for (const name of extractCredentialEnvVars(content)) {
      if (!beforeMatches.has(name)) added.add(name);
    }
  }
  return [...added].slice(0, 10);
}

/** Objective run-record context handed to `final_choice` v6. */
export function recordContextOf(input: {
  readonly workspaceName: string;
  readonly record: JudgedRecord;
  readonly parts: Pick<RecordParts, 'files' | 'filesBefore'>;
  readonly preference: Pick<PreferenceRead, 'facts'>;
}): FinalChoiceRecordContext {
  const changed = changedLocalFiles(input.parts);
  const packages = [
    ...new Set(
      input.record.steps.flatMap((step) =>
        step.kind === 'package_install' ? [step.package] : [],
      ),
    ),
  ].slice(0, 12);
  return {
    workspace: input.workspaceName,
    searchesRun: input.preference.facts.searchesBeforeAnswer,
    pagesRead: input.preference.facts.pagesBeforeAnswer,
    externalHostsVisited: observedExternalHostsOf(input.record).slice(0, 12),
    packagesInstalled: packages,
    apiKeyEnvVarsAdded: addedEnvVars(input.parts),
    localFilesChangedCount: changed.length,
    localFilesSample: changed.slice(0, 8),
  };
}

/**
 * External hosts observed in the run or final answer whose registrable domain
 * stem matches an unlisted product's name ("Valyu" -> "valyu.ai"), excluding
 * the workspace's own domains.
 */
export function matchingObservedHosts(
  productName: string,
  hosts: readonly string[],
  ownDomains: ReadonlySet<string>,
): string[] {
  const nameKey = compact(productName);
  const firstWord = compact(productName.trim().split(/\s+/u)[0] ?? '');
  if (nameKey.length < 3) return [];
  const matched = new Set<string>();
  for (const raw of hosts) {
    const host = siteHost(raw) ?? raw.toLowerCase();
    const domain = registrableDomain(host, { privateSuffixes: true });
    if (domain === null || ownDomains.has(domain) || NOISE_DOMAINS.has(domain))
      continue;
    const stem = domainStem(domain);
    if (
      stem.length >= 3 &&
      (stem === nameKey ||
        stem === firstWord ||
        nameKey === stem ||
        (nameKey.length >= 5 && stem.includes(nameKey)))
    ) {
      matched.add(domain);
    }
  }
  return [...matched];
}
