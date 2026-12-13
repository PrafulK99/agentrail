import {
  agentReadinessSkillArtifactMetadataSchema,
  type AgentReadinessSkillArtifactType,
  type CaptureBundle,
  type Observation,
} from '@agentrail/readiness-contracts';
import { onSite } from '@agentrail/readiness-contracts/site';

import { canonicalHttpUrl } from '../../domain/identity.js';
import { publicLinkUrl } from '../foundations/links.js';
import { catalogById, type CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { document, metadata, object } from '../api-auth/metadata.js';
import { parseDocument } from '../foundations/document-structure.js';
import {
  body,
  isDigestOnly,
  mediaType,
  readJson,
  successful,
  unavailable,
} from '../foundations/http.js';
import { rootFile } from '../foundations/site-file-checks.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  unanswered,
  wellKnownFile,
  warning,
} from '../outcomes.js';
import { requestHeader, websiteOf } from '../site-reads.js';
import { unreadMetadata } from '../api-auth/api-description-checks.js';
import { pageFacts } from '../pages/page-facts.js';
import {
  aiCatalogEntryProblem,
  ardEntryProblem,
  entryLabel,
  trustProblem,
  urnPublisher,
} from './ard.js';
import { mcpAuthRequired } from '../../domain/site-evidence.js';
import { servers } from './mcp-checks.js';
import { llmsMcpAddresses } from './mcp-runtime.js';
import { cardValidator, parameterSchema } from './schema.js';
import { webmcpRowChecks } from './webmcp-rows.js';
import { EngineInvariantError } from '../../domain/engine-error.js';

/** A catalogue check's points; a check the catalogue lacks is our bug. */
function pointsOf(id: CatalogId): number {
  const entry = catalogById.get(id);
  if (!entry) throw new EngineInvariantError(`the catalogue has no ${id}`);
  return entry.points;
}

/** The Agent Skills discovery schema a current index declares. */
export const AGENT_SKILLS_SCHEMA =
  'https://schemas.agentskills.io/discovery/0.2.0/schema.json';
const CARD_SCHEMA =
  'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';

/** A metadata file that answered as a document: the parsed value, or null. */
function parsed(o: Observation | undefined): unknown {
  if (!o) return null;
  const d = document(o);
  return d.reason ? null : d.value;
}

/** A catalog file as read: none there, unread, invalid with why, or valid. */
type CatalogRead =
  | {
      readonly kind: 'none' | 'unread';
      readonly file: Observation | undefined;
      readonly cause?: string;
    }
  | {
      readonly kind: 'invalid';
      readonly file: Observation;
      readonly problem: string;
      /** The entries array, when the file had one. */
      readonly entries: readonly unknown[] | null;
    }
  | {
      readonly kind: 'valid';
      readonly file: Observation;
      readonly entries: readonly unknown[];
    };

/** A read catalog's entries array, or null when it had none to read. */
function entriesOf(read: CatalogRead): readonly unknown[] | null {
  return read.kind === 'valid' || read.kind === 'invalid' ? read.entries : null;
}

/** Why an unread catalog was not read. */
function causeOf(read: CatalogRead): string {
  return read.kind === 'unread' ? (read.cause ?? '') : '';
}

/**
 * A catalog file judged by one standard's entry rule: a JSON object with an
 * `entries` array whose every entry passes it.
 */
function readCatalog(
  file: Observation | undefined,
  entryProblem: (entry: unknown) => string | null,
  needsSpecVersion = false,
): CatalogRead {
  if (!file) return { kind: 'unread', file, cause: 'collection.not_observed' };
  if (
    file.state === 'missing' ||
    [404, 410].includes(file.response.status ?? 0)
  )
    return { kind: 'none', file };
  const cause = unavailable(file);
  if (cause) return { kind: 'unread', file, cause };
  if (!successful(file)) return { kind: 'none', file };
  const json = readJson(body(file));
  if (!json)
    return { kind: 'invalid', file, problem: 'not valid JSON', entries: null };
  const value = json.value;
  if (!object(value) || !Array.isArray(value.entries))
    return {
      kind: 'invalid',
      file,
      problem: 'no entries array',
      entries: null,
    };
  const entries: readonly unknown[] = value.entries;
  if (needsSpecVersion && !hasText(value.specVersion))
    return { kind: 'invalid', file, problem: 'no specVersion', entries };
  for (const [index, entry] of entries.entries()) {
    const problem = entryProblem(entry);
    if (problem)
      return {
        kind: 'invalid',
        file,
        problem: `${entryLabel(entry, index)}: ${problem}`,
        entries,
      };
  }
  return { kind: 'valid', file, entries };
}

/** A host on the site's host, under it, or above it (`onSite`: www. aside). */
function sameSite(bundle: CaptureBundle, url: string): boolean {
  const site = websiteOf(bundle).url;
  return onSite(url, site) || onSite(site, url);
}

/** The observation another one was found through. */
function sourceOf(bundle: CaptureBundle, o: Observation) {
  const id = metadata(o)?.sourceObservationId;
  return bundle.observations.find((s) => s.id === id);
}

/**
 * Catalogs the homepage points to: a same-site `<link rel="ard">` or Link
 * header (`legacy` false), or rel="ai-catalog" (`legacy` true).
 */
function homepageCatalogs(bundle: CaptureBundle, legacy: boolean) {
  const home = new URL(entryPage(bundle)?.finalUrl ?? websiteOf(bundle).url)
    .href;
  return bundle.observations.filter((o) => {
    const meta = metadata(o);
    if (meta?.operation !== 'ard.manifest' || !meta.advertised) return false;
    if ((meta.discoveryHint === 'legacy-ai-catalog') !== legacy) return false;
    const source = sourceOf(bundle, o);
    return (
      !!source &&
      (source.finalUrl === home || source.requestedUrl === home) &&
      sameSite(bundle, o.requestedUrl)
    );
  });
}

interface CatalogSource {
  readonly where: string;
  readonly legacy: boolean;
  readonly read: CatalogRead;
}

/**
 * Where ARD v0.91 tells agents to look, in its order: /.well-known/ard.json,
 * a catalog the homepage points to with rel="ard", then the legacy
 * /.well-known/ai-catalog.json or rel="ai-catalog".
 */
function ardSources(bundle: CaptureBundle): CatalogSource[] {
  const at = (file: Observation | undefined, legacy: boolean) => ({
    where: file ? new URL(file.requestedUrl).pathname : '',
    legacy,
    read: readCatalog(file, ardEntryProblem),
  });
  return [
    {
      ...at(
        wellKnownFile(bundle, 'ard.manifest', '/.well-known/ard.json'),
        false,
      ),
      where: '/.well-known/ard.json',
    },
    ...homepageCatalogs(bundle, false).map((o) => ({
      ...at(o, false),
      where: o.requestedUrl,
    })),
    {
      ...at(
        wellKnownFile(bundle, 'ard.manifest', '/.well-known/ai-catalog.json'),
        true,
      ),
      where: '/.well-known/ai-catalog.json',
    },
    ...homepageCatalogs(bundle, true).map((o) => ({
      ...at(o, true),
      where: o.requestedUrl,
    })),
  ];
}

/**
 * The catalog the ARD checks judge: the first valid one in ARD's order, else
 * the first one present but invalid.
 */
function ardCatalogFound(bundle: CaptureBundle) {
  const sources = ardSources(bundle);
  return {
    sources,
    found:
      sources.find((s) => s.read.kind === 'valid') ??
      sources.find((s) => s.read.kind === 'invalid'),
  };
}

/**
 * Entries published where ARD does not require an agent resolving the
 * domain to look: a catalog robots.txt names in an Agentmap directive, or
 * urn:air entries in the homepage's JSON-LD.
 */
function sideChannelEntries(bundle: CaptureBundle): Observation | undefined {
  const agentmap = bundle.observations.find((o) => {
    if (metadata(o)?.operation !== 'ard.manifest') return false;
    const source = sourceOf(bundle, o);
    if (!source || new URL(source.finalUrl).pathname !== '/robots.txt')
      return false;
    const read = readCatalog(o, () => null);
    return read.kind === 'valid' && read.entries.length > 0;
  });
  if (agentmap) return agentmap;
  const home = entryPage(bundle);
  if (!home || !successful(home) || mediaType(home) !== 'text/html')
    return undefined;
  const nodes = pageFacts(body(home), home.finalUrl).jsonLd.flatMap(
    (block) => block ?? [],
  );
  const urn = (v: unknown) => urnPublisher(object(v) ? v.identifier : v);
  return nodes.some(
    (n) =>
      urn(n) !== null ||
      (Array.isArray(n.entries) && n.entries.some((e) => urn(e) !== null)),
  )
    ? home
    : undefined;
}

export const ardCatalog: Check = ({ bundle }) => {
  const { sources, found } = ardCatalogFound(bundle);
  if (found?.read.kind === 'valid')
    return judged(
      'ard-catalog',
      PASSED,
      found.legacy ? 'ard.valid_legacy' : 'ard.valid',
      [found.read.file],
      { details: { url: found.where, entries: found.read.entries.length } },
    );
  // An invalid catalog is the method's 0-point warning, naming the fault.
  if (found?.read.kind === 'invalid')
    return judged(
      'ard-catalog',
      warning(0),
      found.legacy ? 'ard.invalid_legacy' : 'ard.invalid',
      [found.read.file],
      { details: { url: found.where, problem: found.read.problem } },
    );
  const unread = sources.find((s) => s.read.kind === 'unread' && s.read.file);
  if (unread)
    return judged(
      'ard-catalog',
      COULDNT_CHECK,
      'collection.unreadable',
      unread.read.file ? [unread.read.file] : [],
      { details: { cause: causeOf(unread.read) } },
    );
  const notAsked = sources.find((s) => !s.read.file);
  if (notAsked)
    return judged(
      'ard-catalog',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, notAsked.where),
    );
  const side = sideChannelEntries(bundle);
  if (side)
    return judged('ard-catalog', warning(0), 'ard.side_channel', [side], {
      details: { url: side.requestedUrl },
    });
  return judged(
    'ard-catalog',
    FAILED,
    'ard.none',
    sources.flatMap((s) => (s.read.file ? [s.read.file] : [])),
  );
};

export const aiCatalogPublished: Check = ({ bundle }) => {
  const read = readCatalog(
    wellKnownFile(bundle, 'ard.manifest', '/.well-known/ai-catalog.json'),
    aiCatalogEntryProblem,
    true,
  );
  if (read.kind === 'valid')
    return judged(
      'ai-catalog-published',
      PASSED,
      'ai_catalog.valid',
      [read.file],
      {
        details: { entries: read.entries.length },
      },
    );
  if (read.kind === 'invalid')
    return judged(
      'ai-catalog-published',
      warning(0),
      'ai_catalog.invalid',
      [read.file],
      { details: { problem: read.problem } },
    );
  if (read.kind === 'unread' && read.file)
    return judged(
      'ai-catalog-published',
      COULDNT_CHECK,
      'collection.unreadable',
      [read.file],
      { details: { cause: causeOf(read) } },
    );
  // A bonus: no catalog at this address earns nothing and costs nothing.
  return judged(
    'ai-catalog-published',
    NOT_APPLICABLE,
    'ai_catalog.none',
    read.file ? [read.file] : [],
  );
};

/** An entry's urn:air publisher is the site's host, under it, or above it. */
function anchoredHere(bundle: CaptureBundle, entry: unknown): boolean {
  const host = urnPublisher(object(entry) ? entry.identifier : null);
  if (!host) return false;
  const site = websiteOf(bundle).url;
  return onSite(host, site) || onSite(site, host);
}

export const ardEntriesValid: Check = ({ bundle }) => {
  const { found } = ardCatalogFound(bundle);
  if (!found)
    return judged('ard-entries-valid', NOT_APPLICABLE, 'ard.no_catalog', []);
  const entries = entriesOf(found.read);
  // A catalog with no entries array to read was flagged by ARD discovery.
  if (entries === null)
    return judged(
      'ard-entries-valid',
      NOT_APPLICABLE,
      'ard_entries.unparsed',
      found.read.file ? [found.read.file] : [],
      {
        details: {
          url: found.where,
          problem: found.read.kind === 'invalid' ? found.read.problem : '',
        },
      },
    );
  // Each entry on its own: valid by ARD's entry model, with an identifier
  // anchored to the site.
  const problems = entries.map((entry, index) => {
    const problem = ardEntryProblem(entry);
    return problem
      ? `${entryLabel(entry, index)}: ${problem}`
      : anchoredHere(bundle, entry)
        ? null
        : `${entryLabel(entry, index)}: identifier not anchored to the site`;
  });
  const valid = problems.filter((p) => p === null).length;
  const details = {
    valid,
    entries: entries.length,
    url: found.where,
    problems: problems.filter((p) => p !== null).join('; '),
  };
  const evidence = found.read.file ? [found.read.file] : [];
  if (entries.length && valid === entries.length)
    return judged('ard-entries-valid', PASSED, 'ard_entries.valid', evidence, {
      details,
    });
  // Some valid: the share of the check's points the valid entries make.
  const points = pointsOf('ard-entries-valid');
  return judged(
    'ard-entries-valid',
    warning(entries.length ? (points * valid) / entries.length : 0),
    'ard_entries.some_invalid',
    evidence,
    { details },
  );
};

export const ardTrustManifest: Check = ({ bundle }) => {
  const { found } = ardCatalogFound(bundle);
  const entries = found ? entriesOf(found.read) : null;
  if (!found || entries === null)
    return judged(
      'ard-trust-manifest',
      NOT_APPLICABLE,
      'ard.no_catalog',
      found?.read.file ? [found.read.file] : [],
    );
  const evidence = found.read.file ? [found.read.file] : [];
  const judgedTrust = entries
    .filter(object)
    .map((entry) => trustProblem(entry))
    .filter((p) => p !== undefined);
  const accepted = judgedTrust.filter((p) => p === null).length;
  if (accepted)
    return judged('ard-trust-manifest', PASSED, 'ard_trust.present', evidence, {
      details: { trusted: accepted, entries: entries.length },
    });
  // Manifests that are empty or incomplete are reported and earn nothing.
  if (judgedTrust.length)
    return judged(
      'ard-trust-manifest',
      FAILED,
      'ard_trust.incomplete',
      evidence,
      {
        details: { problems: judgedTrust.join('; ') },
      },
    );
  return judged('ard-trust-manifest', FAILED, 'ard_trust.none', evidence);
};

/** The Agent Skills index the scan read, parsed, or why there is none. */
function skillsIndex(bundle: CaptureBundle) {
  const file = rootFile(bundle, '/.well-known/agent-skills/index.json');
  if (!file)
    return { kind: 'unread' as const, file, cause: 'collection.not_observed' };
  if (
    file.state === 'missing' ||
    [404, 410].includes(file.response.status ?? 0)
  )
    return { kind: 'none' as const, file };
  const cause = unavailable(file);
  if (cause) return { kind: 'unread' as const, file, cause };
  if (!successful(file)) return { kind: 'none' as const, file };
  let value: unknown;
  try {
    value = JSON.parse(body(file));
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: 'invalid' as const, file };
    throw error;
  }
  return object(value) && Array.isArray(value.skills)
    ? ({ kind: 'found', file, value, skills: value.skills } as const)
    : ({ kind: 'invalid', file } as const);
}

/**
 * /agents.md, as the method also counts it: a file that answered with text,
 * not a web page; or why it was not read.
 */
function agentsMd(bundle: CaptureBundle) {
  const file = rootFile(bundle, '/agents.md');
  if (!file) return { kind: 'unread' as const, file };
  if (
    file.state === 'missing' ||
    [404, 410].includes(file.response.status ?? 0)
  )
    return { kind: 'none' as const, file };
  const cause = unavailable(file);
  if (cause) return { kind: 'unread' as const, file, cause };
  return successful(file) &&
    body(file).trim() !== '' &&
    !parseDocument(body(file), file.finalUrl).htmlDocument
    ? { kind: 'found' as const, file }
    : { kind: 'none' as const, file };
}

/**
 * An agent discovery file: the Agent Skills index with described skills, or
 * /agents.md. The method also looks at /.well-known/agent-skills and
 * /skills.sh, which the scan does not read.
 */
export const agentDiscoveryFile: Check = ({ bundle }) => {
  const index = skillsIndex(bundle);
  const described =
    index.kind === 'found'
      ? index.skills.filter(
          (s) =>
            object(s) &&
            typeof s.name === 'string' &&
            s.name.trim() !== '' &&
            typeof s.description === 'string' &&
            s.description.trim() !== '',
        )
      : [];
  if (
    index.kind === 'found' &&
    index.skills.length > 0 &&
    described.length === index.skills.length
  )
    return judged(
      'agent-discovery-file',
      PASSED,
      'skills_index.found',
      [index.file],
      { details: { skills: index.skills.length } },
    );
  const md = agentsMd(bundle);
  if (md.kind === 'found')
    return judged('agent-discovery-file', PASSED, 'agents_md.found', [md.file]);
  // An index with no skills is the method's 0-point warning.
  if (index.kind === 'found' && !index.skills.length)
    return judged('agent-discovery-file', warning(0), 'skills_index.empty', [
      index.file,
    ]);
  if (index.kind === 'found')
    return judged(
      'agent-discovery-file',
      FAILED,
      'skills_index.undescribed',
      [index.file],
      { details: { skills: index.skills.length } },
    );
  if (index.kind === 'invalid')
    return judged('agent-discovery-file', FAILED, 'skills_index.invalid', [
      index.file,
    ]);
  const unread = [index, md].find((r) => r.kind === 'unread');
  if (unread)
    return unread.file
      ? judged(
          'agent-discovery-file',
          COULDNT_CHECK,
          'collection.unreadable',
          [unread.file],
          { details: { cause: unread.cause } },
        )
      : judged(
          'agent-discovery-file',
          COULDNT_CHECK,
          'collection.not_observed',
          [],
          unanswered(
            bundle,
            unread === md
              ? '/agents.md'
              : '/.well-known/agent-skills/index.json',
          ),
        );
  return judged(
    'agent-discovery-file',
    FAILED,
    'skills_index.none',
    [index.file, md.file].filter((o): o is Observation => o !== undefined),
  );
};

/** An index entry's digest as 64 hex characters, or null. */
function digestOf(entry: Record<string, unknown>): string | null {
  if (typeof entry.digest === 'string')
    return /^sha256:([0-9a-f]{64})$/u.exec(entry.digest)?.[1] ?? null;
  if (typeof entry.sha256 === 'string')
    return /^[0-9a-f]{64}$/u.test(entry.sha256) ? entry.sha256 : null;
  return null;
}

/**
 * Legacy Accept header sent on skill-artifact reads in stored bundles captured
 * before observations recorded explicit `payload.skillArtifact` metadata.
 */
const LEGACY_SKILL_ARTIFACT_ACCEPT = 'text/markdown, */*';

/** An index entry the check can verify: typed, with a digest and a usable address. */
interface SampledSkill {
  readonly entry: Record<string, unknown>;
  /** The entry's address, resolved against the index's own. */
  readonly url: string;
  readonly type: AgentReadinessSkillArtifactType;
}

/**
 * True when an observation carries explicit `payload.skillArtifact` metadata
 * recorded by the collector for a sampled Agent Skills artifact read.
 */
function isSkillArtifactObservation(o: Observation): boolean {
  return (
    o.kind === 'http' &&
    object(o.payload) &&
    agentReadinessSkillArtifactMetadataSchema.safeParse(o.payload.skillArtifact)
      .success
  );
}

/**
 * Finds the observation made for the sampled skill artifact: prefers an HTTP
 * observation carrying explicit `payload.skillArtifact` metadata, falling back
 * to the legacy Accept header only for older stored bundles without it.
 */
function findSkillArtifactObservation(
  bundle: CaptureBundle,
  url: string,
): Observation | undefined {
  const candidates = bundle.observations.filter(
    (o) => o.kind === 'http' && canonicalHttpUrl(o.requestedUrl) === url,
  );
  return (
    candidates.find(isSkillArtifactObservation) ??
    candidates.find(
      (o) => requestHeader(o, 'accept') === LEGACY_SKILL_ARTIFACT_ACCEPT,
    )
  );
}

/**
 * The one artifact of an Agent Skills index whose digest is checked, as the
 * method samples it: its first typed skill-md entry, otherwise its first
 * typed archive. An entry is typed when it has a type, a digest and an
 * address that resolves against the index's (`https://[` does not). Null when
 * the index is not the v2 schema the check samples (the check stops there),
 * or lists no such entry. The collector reads this one; the check compares
 * its digest.
 */
export function sampledSkillArtifact(
  index: unknown,
  indexUrl: string,
): SampledSkill | null {
  if (
    !object(index) ||
    index.$schema !== AGENT_SKILLS_SCHEMA ||
    !Array.isArray(index.skills)
  )
    return null;
  const typed = index.skills.flatMap((e: unknown): SampledSkill[] => {
    if (
      !object(e) ||
      (e.type !== 'skill-md' && e.type !== 'archive') ||
      typeof e.url !== 'string' ||
      digestOf(e) === null
    )
      return [];
    const resolved = URL.parse(e.url, indexUrl);
    const url = resolved && publicLinkUrl(resolved.href);
    return url ? [{ entry: e, url, type: e.type }] : [];
  });
  return typed.find((e) => e.type === 'skill-md') ?? typed[0] ?? null;
}

export const agentSkillsIndexConformance: Check = ({ bundle }) => {
  const index = skillsIndex(bundle);
  if (index.kind === 'none')
    return judged(
      'agent-skills-index-v2',
      NOT_APPLICABLE,
      'skills_index.none',
      [index.file],
    );
  if (index.kind === 'unread')
    return judged(
      'agent-skills-index-v2',
      COULDNT_CHECK,
      index.file ? 'collection.unreadable' : 'collection.not_observed',
      index.file ? [index.file] : [],
      index.file
        ? { details: { cause: index.cause } }
        : unanswered(bundle, '/.well-known/agent-skills/index.json'),
    );
  if (index.kind === 'invalid')
    return judged('agent-skills-index-v2', FAILED, 'skills_index.invalid', [
      index.file,
    ]);
  const schema = object(index.value) ? index.value.$schema : undefined;
  if (schema !== AGENT_SKILLS_SCHEMA)
    return judged(
      'agent-skills-index-v2',
      warning(1),
      'skills_v2.schema',
      [index.file],
      {
        details: { schema: typeof schema === 'string' ? schema : 'none' },
      },
    );
  const sampled = sampledSkillArtifact(index.value, index.file.finalUrl);
  if (!sampled)
    return judged(
      'agent-skills-index-v2',
      FAILED,
      'skills_v2.untyped',
      [index.file],
      {
        details: { typed: 0, skills: index.skills.length },
      },
    );
  // One artifact's digest is checked, as the method samples it
  // (`sampledSkillArtifact`). The rest are not fetched. The digest is of the
  // artifact's bytes, as the collector hashed them on the dedicated artifact
  // read (`payload.skillArtifact`), not on a page read of the same address,
  // which may have been answered with another representation: a complete read,
  // or an archive's, which keeps only its digest.
  const artifact = findSkillArtifactObservation(bundle, sampled.url);
  const answered =
    artifact !== undefined &&
    (successful(artifact) ||
      (isDigestOnly(artifact) &&
        (artifact.response.status ?? 0) >= 200 &&
        (artifact.response.status ?? 0) < 300));
  const actual =
    answered &&
    object(artifact.payload) &&
    typeof artifact.payload.bodySha256 === 'string' &&
    /^[0-9a-f]{64}$/u.test(artifact.payload.bodySha256)
      ? artifact.payload.bodySha256
      : null;
  if (!artifact || actual === null)
    return judged(
      'agent-skills-index-v2',
      COULDNT_CHECK,
      'collection.not_observed',
      artifact ? [index.file, artifact] : [index.file],
    );
  const first = sampled.entry;
  const verified = actual === digestOf(first);
  return judged(
    'agent-skills-index-v2',
    verified ? PASSED : FAILED,
    verified ? 'skills_v2.verified' : 'skills_v2.digest_mismatch',
    [index.file, artifact],
    {
      details: {
        name: typeof first.name === 'string' ? first.name : sampled.url,
        type: String(first.type),
        others: index.skills.length - 1,
      },
    },
  );
};

/** The MCP server card at the site's well-known address, parsed. */
function wellKnownCard(bundle: CaptureBundle) {
  const file = wellKnownFile(
    bundle,
    'mcp.card',
    '/.well-known/mcp/server-card.json',
  );
  const value = file && successful(file) ? parsed(file) : null;
  return { file, card: object(value) ? value : null };
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** A card the scan read that answered as a JSON object. */
function readCard(o: Observation | undefined) {
  if (!o || !successful(o)) return null;
  const value = parsed(o);
  return object(value) ? { o, card: value } : null;
}

/** `<server URL>/server-card`, the address MCP clients ask a server's card at. */
function cardBeside(server: string): string {
  const url = new URL(server);
  url.pathname = url.pathname.replace(/\/$/u, '') + '/server-card';
  return url.href;
}

/** Cards the scan read at `<server URL>/server-card` for a server it reached. */
function serverCards(bundle: CaptureBundle) {
  const addresses = new Set(
    servers(bundle).map((s) => cardBeside(s.o.requestedUrl)),
  );
  return bundle.observations
    .filter(
      (o) =>
        metadata(o)?.operation === 'mcp.card' && addresses.has(o.requestedUrl),
    )
    .flatMap((o) => readCard(o) ?? []);
}

/**
 * Cards a catalog lists (/.well-known/ai-catalog.json, or the same catalog
 * at /.well-known/ard.json), read where they resolve; `ownDomain` keeps only
 * those hosted on the site's own domain.
 */
function catalogCards(bundle: CaptureBundle, ownDomain: boolean) {
  return bundle.observations
    .filter((o) => {
      if (metadata(o)?.operation !== 'mcp.card') return false;
      const source = sourceOf(bundle, o);
      return (
        !!source &&
        metadata(source)?.operation === 'ard.manifest' &&
        ['/.well-known/ai-catalog.json', '/.well-known/ard.json'].includes(
          new URL(source.requestedUrl).pathname,
        ) &&
        (!ownDomain || sameSite(bundle, o.requestedUrl))
      );
    })
    .flatMap((o) => readCard(o) ?? []);
}

/** A card's icon: an `icons` item with a `src`, or an `icon` address. */
function hasIcon(card: Record<string, unknown>): boolean {
  return (
    (Array.isArray(card.icons) &&
      card.icons.some((i) => object(i) && hasText(i.src))) ||
    hasText(card.icon)
  );
}

/**
 * The server card matched to the MCP server -- at `<server URL>/server-card`,
 * listed in /.well-known/ai-catalog.json, or at
 * /.well-known/mcp/server-card.json -- then the manifest at /.well-known/mcp.json,
 * read for a display name (name or title), an icon and a description. The
 * method also reads /.well-known/mcp/manifest.json, /mcp.json and
 * /.well-known/ai-plugin.json, which the scan does not; and, on a scan of
 * one server's address under a path, counts an origin file only when it
 * names that server or none, a case this does not tell apart.
 */
export const registryBranding: Check = ({ bundle }) => {
  const wellKnown = wellKnownCard(bundle);
  const manifest = rootFile(bundle, '/.well-known/mcp.json');
  const cards = [
    ...serverCards(bundle),
    ...catalogCards(bundle, false),
    ...[wellKnown.file, manifest].flatMap((o) => readCard(o) ?? []),
  ];
  const graded = cards.map(({ o, card }) => ({
    o,
    named: hasText(card.title) || hasText(card.name),
    described: hasText(card.description),
    icon: hasIcon(card),
  }));
  const best =
    graded.find((c) => c.named && c.described && c.icon) ??
    graded.find((c) => c.named && c.described);
  if (best)
    return judged(
      'registry-branding',
      best.icon ? PASSED : warning(1),
      best.icon ? 'branding.complete' : 'branding.no_icon',
      [best.o],
      { details: { url: best.o.requestedUrl } },
    );
  if (cards.length)
    return judged(
      'registry-branding',
      FAILED,
      'branding.none',
      cards.map((c) => c.o),
    );
  if (!wellKnown.file || !manifest)
    return judged(
      'registry-branding',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/.well-known/mcp/server-card.json'),
    );
  // No card anywhere: branding applies only where an MCP server is known.
  return servers(bundle).length
    ? judged('registry-branding', FAILED, 'branding.none', [
        wellKnown.file,
        manifest,
      ])
    : judged('registry-branding', NOT_APPLICABLE, 'branding.no_server', [
        wellKnown.file,
        manifest,
      ]);
};

export const mcpServerCard: Check = ({ bundle }) => {
  const cards = bundle.observations.filter(
    (o) =>
      metadata(o)?.operation === 'mcp.card' &&
      successful(o) &&
      object(parsed(o)),
  );
  if (!cards.length)
    return (
      unreadMetadata(
        bundle,
        'mcp-server-card',
        'mcp.card',
        '/.well-known/mcp/server-card.json',
      ) ??
      judged(
        'mcp-server-card',
        FAILED,
        'card.none',
        bundle.observations.filter(
          (o) => metadata(o)?.operation === 'mcp.card',
        ),
      )
    );
  const judgeCard = (o: Observation) => {
    const card = parsed(o) as Record<string, unknown>;
    const missing = ['name', 'description', 'version'].filter(
      (k) => !hasText(card[k]),
    );
    const extension = card.$schema === CARD_SCHEMA && !!cardValidator(card);
    // A card without the extension's $schema is read too; a tools list
    // completes it.
    const complete = extension || Array.isArray(card.tools);
    return { o, missing, complete };
  };
  const judgedCards = cards.map(judgeCard);
  const best =
    judgedCards.find((c) => c.complete && !c.missing.length) ??
    judgedCards.find((c) => c.complete);
  if (!best)
    return judged('mcp-server-card', FAILED, 'card.incomplete', cards, {
      details: { url: cards[0]?.requestedUrl ?? '' },
    });
  return judged(
    'mcp-server-card',
    best.missing.length ? warning(1) : PASSED,
    best.missing.length ? 'card.missing_fields' : 'card.complete',
    [best.o],
    { details: { url: best.o.requestedUrl, missing: best.missing.join(', ') } },
  );
};

/**
 * MCP server discoverable where MCP clients look: a card on the site's own
 * domain listed in its catalog, or a card at `<server URL>/server-card`;
 * also where sites announce one by conventions no MCP spec defines: a card
 * at /.well-known/mcp/server-card.json, a /.well-known/mcp.json manifest,
 * the server named in llms.txt, or /.well-known/mcp redirecting to a server
 * that answered. A server the scan knows of that none of these names is the
 * method's 1-point warning.
 */
export const mcpWellKnownDiscovery: Check = ({ bundle }) => {
  const id = 'mcp-well-known-discovery';
  const pass = (
    reason:
      | 'mcp_discovery.catalog'
      | 'mcp_discovery.server_card'
      | 'mcp_discovery.well_known'
      | 'mcp_discovery.llms'
      | 'mcp_discovery.redirect',
    o: Observation,
    url: string,
  ) => judged(id, PASSED, reason, [o], { details: { url } });
  const [listed] = catalogCards(bundle, true);
  if (listed)
    return pass('mcp_discovery.catalog', listed.o, listed.o.requestedUrl);
  const [beside] = serverCards(bundle);
  if (beside)
    return pass('mcp_discovery.server_card', beside.o, beside.o.requestedUrl);
  const { file, card } = wellKnownCard(bundle);
  if (file && card)
    return pass('mcp_discovery.well_known', file, file.requestedUrl);
  const manifest = rootFile(bundle, '/.well-known/mcp.json');
  const manifestCard = readCard(manifest);
  if (manifestCard)
    return pass(
      'mcp_discovery.well_known',
      manifestCard.o,
      manifestCard.o.requestedUrl,
    );
  const llms = rootFile(bundle, '/llms.txt');
  const llmsText =
    llms &&
    successful(llms) &&
    !parseDocument(body(llms), llms.finalUrl).htmlDocument
      ? body(llms)
      : null;
  const named = llmsText ? llmsMcpAddresses(llmsText)[0] : undefined;
  if (llms && named) return pass('mcp_discovery.llms', llms, named);
  // /.well-known/mcp counts only as a redirect to a server that answered.
  const wellKnown = rootFile(bundle, '/.well-known/mcp');
  const working = servers(bundle).filter(
    (s) => s.connected || mcpAuthRequired(s.o),
  );
  if (
    wellKnown &&
    wellKnown.finalUrl !== wellKnown.requestedUrl &&
    working.some(
      (s) =>
        s.o.requestedUrl === wellKnown.finalUrl ||
        s.o.finalUrl === wellKnown.finalUrl,
    )
  )
    return pass('mcp_discovery.redirect', wellKnown, wellKnown.finalUrl);
  // Each place the server could be named was read before it counts as absent.
  if (!wellKnown || !file || !llms || !manifest)
    return judged(id, COULDNT_CHECK, 'collection.not_observed', []);
  const seen = [wellKnown, file, llms, manifest];
  const [known] = working;
  return known
    ? judged(id, warning(1), 'mcp_discovery.unlisted', [known.o, ...seen], {
        details: { url: known.o.requestedUrl },
      })
    : judged(id, FAILED, 'mcp_discovery.none', seen);
};

/** WebMCP named in the text of anything the scan read. */
function webMcpMentioned(bundle: CaptureBundle): Observation | undefined {
  return bundle.observations.find(
    (o) =>
      o.kind === 'http' &&
      successful(o) &&
      o.response.text !== null &&
      /\bwebmcp\b/iu.test(
        mediaType(o) === 'text/html'
          ? parseDocument(body(o), o.finalUrl).text
          : body(o),
      ),
  );
}

/**
 * A row's credit in the tools' grade: a pass all of it, a warning 0.6, a
 * fail none; not applicable, and the rows the scan cannot judge (stub,
 * entry point, coverage), are out of the grade.
 *
 * Agentrail's scoring model weighs the judged rows equally and counts a
 * warning as 0.6 of a pass, calibrated against four reference score and grade
 * pairs (73/100 = 5.6, 64 = 4.8, 78 = 6.4 and 75 = 6.4). Coverage is out of
 * this grade, so the rows here weigh the same.
 */
function rowCredit(status: string): number | null {
  if (status === 'passed') return 1;
  if (status === 'warning') return 0.6;
  if (status === 'failed') return 0;
  return null;
}

/**
 * The page's WebMCP grade, 0 to 1, over the rows the scan judged, weighted
 * equally; null when no row was judged.
 */
function webmcpGrade(input: Parameters<Check>[0]) {
  let earned = 0;
  let weight = 0;
  const rows: string[] = [];
  for (const [id, check] of Object.entries(webmcpRowChecks) as [
    CatalogId,
    Check,
  ][]) {
    const credit = rowCredit(check(input).status);
    if (credit === null) continue;
    earned += credit;
    weight += 1;
    rows.push(`${id.replace('webmcp-', '')} ${String(credit)}`);
  }
  return weight ? { grade: earned / weight, rows: rows.join(', ') } : null;
}

/**
 * The check's points from a grade: 8 x the grade rounded to the nearest
 * tenth, so 73/100 earns 5.6, 64 earns 4.8, and 78 and 75 earn 6.4.
 */
function gradePoints(grade: number, cap = 1): number {
  const points = pointsOf('webmcp');
  return (points * Math.min(cap * 10, Math.round(grade * 10))) / 10;
}

export const webmcp: Check = (input) => {
  const { bundle } = input;
  const entry = entryPage(bundle);
  const address = entry
    ? new URL(entry.requestedUrl).href
    : websiteOf(bundle).url;
  const browser = bundle.observations.find(
    (o) => o.kind === 'browser' && o.requestedUrl === address,
  );
  if (!browser)
    return judged('webmcp', COULDNT_CHECK, 'collection.not_observed', []);
  const payload = browser.payload as {
    tools: readonly { inputSchemaJson: string }[];
    variants: readonly { declarations: readonly unknown[] }[];
  };
  const tools = payload.tools;
  const declarations = payload.variants.reduce(
    (n, v) => n + v.declarations.length,
    0,
  );
  // A page Chrome did not finish reading leaves empty lists, not proof of
  // no tools.
  if (!tools.length && !declarations && browser.state !== 'complete')
    return judged('webmcp', COULDNT_CHECK, 'collection.unreadable', [browser], {
      details: { cause: browser.state },
    });
  if (tools.length) {
    // A tool whose schema is too large or deep to walk is one the grade
    // cannot read: all of them unreadable is the method's 40% tier; some
    // caps the grade at 90%.
    const unreadable = tools.filter(
      (t) =>
        parameterSchema(JSON.parse(t.inputSchemaJson)) === 'agent.schema_limit',
    ).length;
    const points = pointsOf('webmcp');
    if (unreadable === tools.length)
      return judged(
        'webmcp',
        warning((points * 4) / 10),
        'webmcp.unreadable',
        [browser],
        {
          details: { tools: tools.length },
        },
      );
    const graded = webmcpGrade(input);
    if (!graded)
      return judged(
        'webmcp',
        COULDNT_CHECK,
        'collection.unreadable',
        [browser],
        {
          details: { cause: 'no WebMCP row could be judged' },
        },
      );
    const earned = gradePoints(graded.grade, unreadable ? 0.9 : 1);
    return judged(
      'webmcp',
      earned >= points ? PASSED : warning(earned),
      'webmcp.graded',
      [browser],
      {
        details: {
          tools: tools.length,
          grade: Math.round(graded.grade * 100),
          rows: graded.rows,
          unreadable,
        },
      },
    );
  }
  // Declarative form tools and a mere mention earn nothing.
  if (declarations)
    return judged('webmcp', warning(0), 'webmcp.declarative_only', [browser], {
      details: { declarations },
    });
  const mention = webMcpMentioned(bundle);
  return judged(
    'webmcp',
    mention ? warning(0) : FAILED,
    mention ? 'webmcp.mentioned' : 'webmcp.none',
    mention ? [browser, mention] : [browser],
    { details: { url: mention?.finalUrl ?? '' } },
  );
};

export const discoveryFileChecks: Partial<Record<CatalogId, Check>> = {
  'ard-catalog': ardCatalog,
  'ai-catalog-published': aiCatalogPublished,
  'ard-entries-valid': ardEntriesValid,
  'ard-trust-manifest': ardTrustManifest,
  'agent-discovery-file': agentDiscoveryFile,
  'agent-skills-index-v2': agentSkillsIndexConformance,
  'registry-branding': registryBranding,
  'mcp-server-card': mcpServerCard,
  'mcp-well-known-discovery': mcpWellKnownDiscovery,
  webmcp,
};
