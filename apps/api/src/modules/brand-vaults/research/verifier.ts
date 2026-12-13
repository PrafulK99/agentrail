import { BRAND_SURFACE_KINDS } from '@agentrail/contracts';
import { urlOf } from '@agentrail/contracts/site';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import {
  MAX_WORDING_LENGTH,
  carriesCompanyName,
  entityIdentity,
  ownDocsName,
  type Candidate,
  type CompanyContext,
  type CurrentEvidence,
  type CurrentFact,
  type EntityRef,
  type Finding,
  type PackageRecord,
} from './candidate.js';
import { namedAsCompany, normalisedName } from './lists.js';

/**
 * The checks every candidate must pass before it is written. A candidate that fails one is
 * not written: research's own rejects are never shown (decided 2026-11-07).
 * The reason stays in the run, for the decider and the tests.
 */

export type BrandRejectionReason =
  | 'excerpt_not_found'
  | 'no_link_back'
  | 'not_in_registry'
  | 'domain_not_verified'
  | 'not_path_scoped'
  | 'reserved_surface_host'
  | 'wording_too_long'
  // A product named only as the company: the company is never a product.
  | 'named_as_company';

export interface VerifierContext {
  readonly company: CompanyContext;
  /** GitHub organisations the company (or, for a competitor's things, that competitor) owns, lowercased. */
  readonly githubOrgs: ReadonlySet<string>;
  /**
   * Package names the company's own read pages install or link to on their
   * registry (`npm i -g mailer-cli`, `npmjs.com/package/mailer-cli`), each
   * by its registry's rule (`ownDocsName`); see `installedOrLinkedPackages`.
   */
  readonly namedInOwnDocs: ReadonlySet<string>;
  /** Registry reads by entity key (`npm:mailer`). */
  readonly packages: ReadonlyMap<string, PackageRecord>;
  /** Competitor domains verified the same way as the company's (decided by the service). */
  readonly verifiedCompetitorDomains: ReadonlySet<string>;
  /** Owner of each surface entity by entityIdentity, from live/candidate belongs_to links. */
  readonly surfaceOwners: ReadonlyMap<string, EntityRef>;
  /** The names the company goes by, normalised (`companyNames`, lists.ts). */
  readonly companyNames: ReadonlySet<string>;
  /**
   * The key of the only product the vault and this run name, when there is
   * one (`soleProductKey`, lists.ts): a company that sells one line keeps it
   * under its own name.
   */
  readonly soleProductKey: string | null;
}

/** The first check the candidate fails, or null when it passes them all. */
export function verifyCandidate(
  candidate: Candidate,
  context: VerifierContext,
): BrandRejectionReason | null {
  const { source } = candidate;
  // 1. A model's value counts only when its excerpt is in the capture.
  if (
    (source.kind === 'capture' || source.kind === 'private') &&
    source.excerpt !== null &&
    !source.excerpt.located
  ) {
    return 'excerpt_not_found';
  }

  // 3. A competitor's domain is verified the same way as the company's.
  if (
    candidate.entity.kind === 'competitor' &&
    !context.verifiedCompetitorDomains.has(candidate.entity.key)
  ) {
    return 'domain_not_verified';
  }

  // 2. A package, binary or MCP server links back to its owner.
  const linkBack = linkBackSubject(
    candidate,
    source.kind === 'capture' && source.origin === 'registry',
  );
  if (linkBack !== null && !readFromOwnFiles(candidate, context)) {
    const reason = checkLinkBack(linkBack, context, source.kind === 'research');
    if (reason !== null) return reason;
  }

  return factRejection(candidate, context);
}

// 4. A host inside a bigger company's domain is path-scoped. 5. The company
// is never a product: a product whose key or any name is only the
// company's name is not written, whichever source found it.
function factRejection(
  fact: Finding,
  context: VerifierContext,
): BrandRejectionReason | null {
  if (onReservedSurface(fact)) return 'reserved_surface_host';
  if (fact.attribute === 'host' && !hostScoped(fact, context))
    return 'not_path_scoped';
  if (
    fact.attribute === 'wording' &&
    typeof fact.value.text === 'string' &&
    fact.value.text.length > MAX_WORDING_LENGTH
  )
    return 'wording_too_long';
  return namedAsCompanyReason(fact, context);
}

const SURFACE_KINDS: ReadonlySet<string> = new Set(BRAND_SURFACE_KINDS);
const RESERVED_DOMAINS = [
  'example.com',
  'example.org',
  'example.net',
  'example',
  'invalid',
  'test',
  'localhost',
];

/** RFC 2606 reserves these domains and every subdomain for examples or local use. */
function reservedHost(address: string): boolean {
  const host = urlOf(address)?.hostname;
  if (!host) return false;
  const normalized = host.endsWith('.') ? host.slice(0, -1) : host;
  return RESERVED_DOMAINS.some(
    (domain) => normalized === domain || normalized.endsWith(`.${domain}`),
  );
}

function onReservedSurface(fact: Finding): boolean {
  return (
    (fact.attribute === 'host' &&
      typeof fact.value.host === 'string' &&
      reservedHost(fact.value.host)) ||
    [fact.entity, fact.link].some(
      (entity) =>
        entity !== null &&
        SURFACE_KINDS.has(entity.kind) &&
        reservedHost(entity.key),
    )
  );
}

/**
 * The check a live research fact fails today, or null when it still passes
 * (a full run asks this of every one, and research deletes what it no
 * longer finds). It passes when any of its
 * sources would pass as a candidate, checked as `verifyCandidate` checks
 * one, against what this run read: a package this run's registry read says
 * is gone, or that nothing links back, fails (`packageRejection`), as does a
 * host no longer path-scoped and a product named only as the company. A check
 * whose input this run did not read again passes: an excerpt was found in
 * its capture, whose bytes never change, a competitor's domain is verified
 * only when a run reads its homepage, and a package whose registry document
 * this run did not read, or any package when one of the company's own pages
 * this run asked for was not read (`judgePackages`), is not judged.
 */
export function storedRejection(
  fact: CurrentFact,
  context: VerifierContext,
  /**
   * Whether a package's link-back is judged: not when this run could not
   * read one of the company's own pages, which may be the one that installs
   * it (`namedInOwnDocs` holds only what this run read).
   */
  judgePackages: boolean,
): BrandRejectionReason | null {
  let first: BrandRejectionReason | null = null;
  for (const row of fact.evidence) {
    const subject = linkBackSubject(
      fact,
      row.origin === 'registry' && row.captureId !== null,
    );
    const reason =
      (subject === null || !judgePackages || ownFileEvidence(row, context)
        ? null
        : packageRejection(subject, context)) ?? factRejection(fact, context);
    if (reason === null) return null;
    first ??= reason;
  }
  return first;
}

/**
 * The link-back check where this run's registry read settles it: the
 * registry says the package doesn't exist, or it was read and nothing links
 * it back (`linksBack`). A package whose registry this run did not read is
 * not judged.
 */
function packageRejection(
  subject: LinkBackSubject,
  context: VerifierContext,
): BrandRejectionReason | null {
  const record = context.packages.get(subject.packageKey);
  if (record?.status === 'not_found') return 'not_in_registry';
  if (record?.status !== 'found' || linksBack(subject, context)) return null;
  return 'no_link_back';
}

/**
 * The package entities today's research rejects as a whole, by
 * `entityIdentity`: one whose package (its `registry_package`, live or found
 * this run) this run's registry read rejects (`packageRejection`), unless
 * the company's own files state it. Every research fact of such an entity
 * goes with its package, whatever document stated it: its binary, install
 * command, version, language, repository, `--help` commands and its link to
 * its owner. Buildrunner's vault kept a stranger's npm `buildrunner` with all
 * of them, because a prose line (`npm install with Buildrunner caching`)
 * once linked it back.
 */
export function rejectedPackages(
  input: {
    readonly candidates: readonly Candidate[];
    readonly current: readonly CurrentFact[];
  },
  context: VerifierContext,
): Set<string> {
  const packages = new Map<
    string,
    { readonly subject: LinkBackSubject; ownFile: boolean }
  >();
  const add = (fact: Finding, ownFile: boolean) => {
    if (fact.attribute !== 'registry_package') return;
    const subject = linkBackSubject(fact, false);
    if (subject === null) return;
    const identity = entityIdentity(fact.entity);
    const held = packages.get(identity);
    if (held === undefined) packages.set(identity, { subject, ownFile });
    else held.ownFile ||= ownFile;
  };
  for (const candidate of input.candidates)
    add(candidate, readFromOwnFiles(candidate, context));
  for (const fact of input.current)
    if (fact.status === 'live')
      add(
        fact,
        fact.evidence.some((row) => ownFileEvidence(row, context)),
      );
  return new Set(
    [...packages].flatMap(([identity, { subject, ownFile }]) =>
      !ownFile && packageRejection(subject, context) !== null ? [identity] : [],
    ),
  );
}

function namedAsCompanyReason(
  fact: Finding,
  context: VerifierContext,
): BrandRejectionReason | null {
  if (fact.entity.kind !== 'product') return null;
  if (fact.entity.key === context.soleProductKey) return null;
  const named =
    context.companyNames.has(normalisedName(fact.entity.key)) ||
    ((fact.attribute === 'name' || fact.attribute === 'alias') &&
      typeof fact.value.text === 'string' &&
      namedAsCompany(fact.value.text, context.companyNames));
  return named ? 'named_as_company' : null;
}

export interface LinkBackSubject {
  /** The registry read's key, `npm:mailer`. */
  readonly packageKey: string;
  /** The name the company's own docs would use for it (`ownDocsName`). */
  readonly name: string;
}

// What a fact's link-back is checked on: a registry package by its own
// registry and name, a binary by its CLI's package (never by the binary's own
// name: Buildrunner's name is on every page it has, and so is the `buildrunner`
// binary of a stranger's npm `buildrunner-cli`), an MCP server by its URL, and
// any other fact a registry document states (`fromRegistry`) by the package
// it is about.
function linkBackSubject(
  fact: Finding,
  fromRegistry: boolean,
): LinkBackSubject | null {
  if (fact.attribute === 'registry_package') {
    const registry = String(fact.value.registry);
    const name = String(fact.value.package);
    return {
      packageKey: `${registry}:${name}`,
      name: ownDocsName(registry, name),
    };
  }
  if (fact.attribute === 'binary') return packageSubject(fact.entity);
  if (
    fact.entity.kind === 'mcp_server' &&
    (fact.attribute === 'transport' || fact.attribute === 'server_name')
  ) {
    return {
      packageKey: fact.entity.key,
      name:
        fact.attribute === 'server_name'
          ? String(fact.value.name).toLowerCase()
          : fact.entity.key.toLowerCase(),
    };
  }
  // Everything else the registry reader states about a package (its
  // language, repository, import name, version) stands or falls with the
  // package: the link-back decides whether it is the company's at all.
  return fromRegistry ? packageSubject(fact.entity) : null;
}

/** A package entity (`npm:mailer-cli`) as its link-back subject. */
function packageSubject(entity: EntityRef): LinkBackSubject {
  const { key } = entity;
  const at = key.indexOf(':');
  return {
    packageKey: key,
    name: ownDocsName(key.slice(0, at), key.slice(at + 1)),
  };
}

// Code read from the company's own files states its own packages: a file on
// its own domain, or one read through its GitHub connection.
function readFromOwnFiles(
  candidate: Candidate,
  context: VerifierContext,
): boolean {
  const { source } = candidate;
  if (source.kind === 'private') return source.origin === 'file';
  if (source.kind !== 'capture') return false;
  if (source.origin !== 'file' && source.origin !== 'page') return false;
  return (
    registrableDomain(source.url, { privateSuffixes: true }) ===
    context.company.domain
  );
}

/** A stored fact's source that is the company's own file (`readFromOwnFiles`). */
function ownFileEvidence(
  row: CurrentEvidence,
  context: VerifierContext,
): boolean {
  if (row.privateUrl !== null) return row.origin === 'file';
  if (row.origin !== 'file' && row.origin !== 'page') return false;
  return (
    row.url !== null &&
    registrableDomain(row.url, { privateSuffixes: true }) ===
      context.company.domain
  );
}

/**
 * Whether something shows the package is the company's: its own pages
 * install it or link to it on its registry and its name carries the
 * company's (`carriesCompanyName`), its repository is in the
 * company's GitHub organisation, or its registry name is in the company's
 * namespace. A homepage pointing at the company is not enough. The
 * install probe asks this before it installs anything, so a package nothing
 * links back is never run.
 */
export function linksBack(
  subject: LinkBackSubject,
  context: Pick<
    VerifierContext,
    'company' | 'githubOrgs' | 'namedInOwnDocs' | 'packages'
  >,
): boolean {
  // The company's pages install or link npm and PyPI packages only
  // (`INSTALLERS`, `REGISTRY_LINKS`): a provider's "binary" identifier named
  // like the CLI (parcelbox-sh.example's `binary:parcelbox`) is not one of them.
  const registry = subject.packageKey.slice(0, subject.packageKey.indexOf(':'));
  if (
    registry in INSTALLERS &&
    context.namedInOwnDocs.has(subject.name) &&
    carriesCompanyName(subject.name, context.company)
  )
    return true;
  const record = context.packages.get(subject.packageKey);
  if (record?.status !== 'found') return false;
  return (
    repositoryInOrg(record.repository, context.githubOrgs) ||
    registryNameOwned(record.registryName, context)
  );
}

function checkLinkBack(
  subject: LinkBackSubject,
  context: VerifierContext,
  fromResearch: boolean,
): BrandRejectionReason | null {
  const record = context.packages.get(subject.packageKey);
  if (record?.status === 'not_found') return 'not_in_registry';
  if (linksBack(subject, context)) return null;
  // A research provider's identifier is a hint: it stands only
  // when something links it back. Unchecked, it would go live as it is,
  // since every fact that passes is live (2026-11-07); Parallel's
  // `@usebuildrunner/sandbox` (404 on npm) did on 2026-11-08.
  if (fromResearch) return 'no_link_back';
  // Not read, or the registry was down: verification pending, never a
  // rejection.
  if (record === undefined || record.status === 'unread') return null;
  return 'no_link_back';
}

// An install command names its packages after the installer and its flags.
// Where the installer starts the command (a line, or after a shell prompt,
// `&&`, `;` or `|`), every word after it is one of its flags or packages
// (`npm install react-email react react-dom -E`). In a sentence, only the
// name right after the installer and its flags counts, and only when the
// command ends there (`… from Python: pip install parcelbox-sdk.`): prose
// that names an installer installs nothing (`Speed up npm install with
// Buildrunner caching.` named `with` and `buildrunner` until 2026-11-09). A
// runner names only one, the first argument after its flags: everything
// after it is that package's own arguments (`npx neon@latest skills -y` runs
// `neon`, never `skills`). A registry link names one after the registry's
// package path, perhaps followed by a slash. A name ends where a package
// name can't go on, so `npm i buildrunner` is not found in
// `npm i buildrunner-cli`. Installers, runners and links are matched in any
// case; a name by its registry's rule (`ownDocsName`).
const INSTALLERS: Readonly<Record<string, string>> = {
  npm: String.raw`(?i:npm (?:i|install|add)|pnpm add|yarn (?:global )?add|bun add)`,
  pypi: String.raw`(?i:pip3? install|pipx install|uv (?:add|tool install|pip install))`,
};
const RUNNERS: Readonly<Record<string, string>> = {
  npm: String.raw`(?i:npx|pnpm dlx|yarn dlx|bunx|bun x)`,
  pypi: String.raw`(?i:pipx run|uvx|uv tool run)`,
};
const REGISTRY_LINKS: Readonly<Record<string, string>> = {
  npm: String.raw`(?i:npmjs\.com/package/)`,
  pypi: String.raw`(?i:pypi\.org/project/)`,
};
const OTHER_ARGUMENTS = String.raw`(?: [^\s;&|#]+)*?`;
const FLAGS = String.raw`(?: -{1,2}[A-Za-z-]+)*`;
const LINE_START = String.raw`(?:^|[;&|]) ?(?:[$>%] )?`;
const COMMAND_START = String.raw`(?:^|[^A-Za-z0-9@/._-])`;
// The command ends after the name: the line does, a separator or a comment
// follows, or a sentence's punctuation.
const COMMAND_END = String.raw`(?= ?(?:$|[;&|#])| ?[.,;:)](?: |$))`;
const INSTALLED_NAME_END = String.raw`(?:@\S*)?(?=$|[^A-Za-z0-9._/-])`;
const LINKED_NAME_END = String.raw`(?=$|[^A-Za-z0-9._-])`;

// Tags that end a block of text: a command never runs on past one, even on
// a page served as one line (`<pre>npm install react</pre><p>…</p>`). An
// inline `<code>` span ends a line too, as a Markdown backtick does: it is
// one rendered (`Run <code>npm install mailer</code> to start`).
const BLOCK_TAG =
  /^<\/?(?:p|div|pre|code|li|ul|ol|br|hr|h[1-6]|tr|td|th|table|thead|tbody|section|article|aside|blockquote|figure|figcaption|header|footer|nav|main|details|summary|dt|dd)\b/i;

/** A package name as a pattern, by its registry's rule (`ownDocsName`). */
function namePattern(registry: string, name: string): string {
  const escaped = RegExp.escape(name);
  return registry === 'npm' ? escaped : `(?i:${escaped})`;
}

/**
 * The packages the company's own pages install or link to on their
 * registry, each by its registry's rule (`ownDocsName`): `namedInOwnDocs`. A
 * page is read as text with each block tag, `<code>` tag, line break and
 * inline-code backtick ending a line, and every other tag replaced by its link
 * destination: a link to the registry
 * (`<a href="https://www.npmjs.com/package/dbcloud">npm</a>`) still counts,
 * a highlighted code block (`<span>npm</span> install …`) still reads as one
 * command, and a command never runs into the next line or paragraph. A page
 * that only mentions the name (a docs URL `/buildrunner-cli/overview`) names
 * nothing.
 */
export function installedOrLinkedPackages(
  pages: readonly string[],
  packages: readonly { readonly registry: string; readonly name: string }[],
): string[] {
  const texts = pages.map(commandText);
  const named = new Set<string>();
  for (const { registry, name } of packages) {
    const installer = INSTALLERS[registry];
    const runner = RUNNERS[registry];
    const link = REGISTRY_LINKS[registry];
    if (installer === undefined || runner === undefined || link === undefined)
      continue;
    const escaped = namePattern(registry, name);
    const pattern = new RegExp(
      [
        String.raw`${LINE_START}${installer}${OTHER_ARGUMENTS} ${escaped}${INSTALLED_NAME_END}`,
        String.raw`${COMMAND_START}${installer}${FLAGS} ${escaped}(?:@\S*)?${COMMAND_END}`,
        String.raw`${COMMAND_START}${runner}${FLAGS} ${escaped}${INSTALLED_NAME_END}`,
        String.raw`${link}${escaped}${LINKED_NAME_END}`,
      ].join('|'),
      'm',
    );
    if (texts.some((text) => pattern.test(text)))
      named.add(ownDocsName(registry, name));
  }
  return [...named];
}

/** A page as lines of text a command can be read from (`installedOrLinkedPackages`). */
function commandText(page: string): string {
  return page
    .replace(/<[^>]*>/g, (tag) =>
      BLOCK_TAG.test(tag)
        ? '\n'
        : ` ${/\bhref\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? ''} `,
    )
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/`/g, '\n')
    .replace(/\*/g, ' ')
    .replace(/[^\S\n]+/g, ' ');
}

// A name never ends in a dot, so a sentence's full stop is not part of it
// (`pip install parcelbox-sdk.` on parcelbox-sh.example's homepage).
const PACKAGE_NAME = String.raw`((?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)`;
const PACKAGE_NAME_END = String.raw`(?:@[A-Za-z0-9.^~*-]*[A-Za-z0-9*])?(?=[.,;:)]?(?:$|[^A-Za-z0-9._/@-]))`;

/**
 * The packages the company's own pages install or run, by registry
 * (`npm install -g parcelbox`, `npx parcelbox@latest login`,
 * `pip install parcelbox-sdk`): the packages whose registry documents round 2
 * reads, so a CLI gets its binary and install command from its registry
 * (decided 2026-11-07: packages come from the company's own pages, never a
 * registry search by name). Only the first package of a command is read,
 * and a command is read as `installedOrLinkedPackages` reads one.
 */
export function installedPackages(
  pages: readonly string[],
): { readonly registry: string; readonly name: string }[] {
  const texts = pages.map(commandText);
  const found = new Map<string, { registry: string; name: string }>();
  for (const registry of Object.keys(INSTALLERS)) {
    const installer = INSTALLERS[registry];
    const pattern = new RegExp(
      [
        String.raw`${LINE_START}${installer}${OTHER_ARGUMENTS} ${PACKAGE_NAME}${PACKAGE_NAME_END}`,
        String.raw`${COMMAND_START}${installer}${FLAGS} ${PACKAGE_NAME}${PACKAGE_NAME_END}${COMMAND_END}`,
        String.raw`${COMMAND_START}${RUNNERS[registry]}${FLAGS} ${PACKAGE_NAME}${PACKAGE_NAME_END}`,
      ].join('|'),
      'gm',
    );
    for (const text of texts)
      for (const match of text.matchAll(pattern)) {
        const name = match[1] ?? match[2] ?? match[3];
        if (name !== undefined)
          found.set(`${registry}:${ownDocsName(registry, name)}`, {
            registry,
            name,
          });
      }
  }
  return [...found.values()];
}

function repositoryInOrg(
  repository: string | null,
  orgs: ReadonlySet<string>,
): boolean {
  if (repository === null) return false;
  const org = /github\.com[/:]([A-Za-z0-9_.-]+)\//i.exec(repository)?.[1];
  return org !== undefined && orgs.has(org.toLowerCase());
}

// An MCP registry name is reverse-DNS: `example.mailer/mcp` is in mailer.example's
// namespace, `io.github.mailer/mcp` in the mailer GitHub organisation's.
function registryNameOwned(
  registryName: string | null,
  context: Pick<VerifierContext, 'company' | 'githubOrgs'>,
): boolean {
  if (registryName === null) return false;
  const namespace = registryName.split('/')[0]?.toLowerCase();
  if (namespace === undefined) return false;
  const own = context.company.domain.split('.').reverse().join('.');
  if (namespace === own) return true;
  const github = /^io\.github\.(.+)$/.exec(namespace)?.[1];
  return github !== undefined && context.githubOrgs.has(github);
}

// A host fact sits on a surface or links to one; the surface's owner decides
// whose domain it must be inside.
function hostScoped(candidate: Finding, context: VerifierContext): boolean {
  const value = candidate.value;
  if (typeof value.path === 'string' && value.path !== '') return true;
  const owner = hostOwner(candidate, context);
  if (owner === null) return true;
  if (owner.kind !== 'competitor' && owner.kind !== 'product') return true;
  const [ownerHost = '', ...ownerPath] = owner.key.split('/');
  // A product inside a bigger company's domain is never the whole domain.
  if (ownerPath.some((segment) => segment !== '')) return false;
  const ownerDomain =
    owner.kind === 'competitor'
      ? registrableDomain(ownerHost, { privateSuffixes: true })
      : context.company.domain;
  return (
    registrableDomain(String(value.host), { privateSuffixes: true }) ===
    ownerDomain
  );
}

function hostOwner(
  candidate: Finding,
  context: VerifierContext,
): EntityRef | null {
  const surfaceOwner =
    context.surfaceOwners.get(entityIdentity(candidate.entity)) ??
    (candidate.link
      ? context.surfaceOwners.get(entityIdentity(candidate.link))
      : undefined);
  if (surfaceOwner !== undefined) return surfaceOwner;
  // A host fact on its owner, linking to the surface it names.
  const { kind } = candidate.entity;
  if (kind === 'competitor' || kind === 'product' || kind === 'company') {
    return candidate.entity;
  }
  return null;
}
