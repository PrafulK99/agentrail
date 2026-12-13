import {
  type Observation,
  type CaptureBundle,
  type Assertion,
} from '@agentrail/readiness-contracts';
import { onSite } from '@agentrail/readiness-contracts/site';
import { document, object, result, metadata } from '../api-auth/metadata.js';
import {
  ardValidator,
  ardEntryValidator,
  ardTrustValidator,
} from './schema.js';
import { publicLinkUrl } from '../foundations/links.js';
import ardContext from '../../specifications/agent-interfaces/ard-context.json' with { type: 'json' };
const base = 'https://agenticresourcediscovery.org/ns#';
// Apply the pinned base context first. Remote/redefined core contexts need a
// JSON-LD processor profile that this collector deliberately does not install.
function contextSupported(context: unknown): boolean {
  if (context === undefined) return true;
  if (Array.isArray(context)) return context.every(contextSupported);
  if (typeof context === 'string')
    return context === 'https://agenticresourcediscovery.org/context/v1';
  if (!object(context)) return false;
  return Object.entries(context).every(([key, value]) =>
    key === '@version'
      ? value === 1.1
      : key === '@vocab'
        ? value === base
        : key === 'ard'
          ? value === base
          : Object.hasOwn(ardContext['@context'], key)
            ? JSON.stringify(value) ===
              JSON.stringify(
                ardContext['@context'][
                  key as keyof (typeof ardContext)['@context']
                ],
              )
            : typeof value === 'string' && URL.canParse(value),
  );
}
export function ardEntries(value: unknown): Record<string, unknown>[] {
  return object(value)
    ? Array.isArray(value.entries)
      ? value.entries.filter(object)
      : [value]
    : [];
}
// Document parsing already bounds the tree. Object member order is not a
// semantic difference between the two admitted JSON manifest spellings.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length && a.every((value, i) => sameJson(value, b[i]))
    );
  if (!object(a) || !object(b)) return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]),
    )
  );
}
export function inspectArd(o: Observation, b: CaptureBundle): Assertion[] {
  if (o.kind === 'dns')
    return [
      result('metadata-shape', 'ard.unsupported_dns_advertisement', o),
      result('metadata-consistency', 'ard.unsupported_dns_advertisement', o),
    ];
  const d = document(o);
  let reason = d.reason,
    consistency: string | null = null;
  if (!reason) {
    if (!object(d.value)) reason = 'ard.invalid_manifest';
    else if (
      !contextSupported(d.value['@context']) ||
      ardEntries(d.value).some((e) => !contextSupported(e['@context']))
    )
      reason = 'ard.unsupported_context';
    else if (
      !(Object.hasOwn(d.value, 'entries')
        ? ardValidator(d.value)
        : ardEntryValidator(d.value))
    )
      reason = 'ard.invalid_manifest';
    else
      for (const entry of ardEntries(d.value)) {
        if (entry['@id'] !== undefined && entry['@id'] !== entry.identifier)
          consistency = 'ard.identifier_mismatch';
        const trusts = [entry.trustManifest, entry.TrustManifest].filter(
          (value) => value !== undefined,
        );
        if (trusts.length === 2 && !sameJson(trusts[0], trusts[1])) {
          consistency = 'ard.conflicting_trust_manifests';
        } else
          for (const trust of trusts) {
            if (!ardTrustValidator(trust))
              consistency = 'ard.invalid_trust_manifest';
            else if (object(trust) && typeof trust.identity === 'string') {
              const publisher = String(entry.identifier).split(':')[2];
              const identity = trust.identity;
              if (identity.startsWith('did:'))
                consistency ??= 'ard.unsupported_identity';
              else if (
                !URL.canParse(identity) ||
                new URL(identity).hostname !== publisher
              )
                consistency = 'ard.identity_mismatch';
            }
          }
        if (typeof entry.url === 'string') {
          const safe = publicLinkUrl(entry.url);
          const captured = safe
            ? b.observations.find((r) => r.requestedUrl === safe)
            : undefined;
          if (!captured || captured.state !== 'complete')
            consistency ??= 'ard.reference_unverified';
          else if (
            (captured.response.status ?? 0) < 200 ||
            (captured.response.status ?? 0) >= 300
          )
            consistency = 'ard.reference_http_failure';
        }
      }
  }
  return [
    ...(metadata(o)?.discoveryHint
      ? [result('discovery-hint', 'metadata.absent', o)].map((a) => ({
          ...a,
          reasonCode: 'ard.legacy_compatibility_hint',
        }))
      : []),
    result('metadata-shape', reason, o),
    result('metadata-consistency', reason ?? consistency, o),
  ];
}

/**
 * The entries of a catalog an agent can follow: each object in its `entries`
 * array, or the document itself when it is one entry. No JSON-LD context or
 * full-schema gate: an agent resolving the domain follows an entry's url
 * whatever else the entry lacks (the AI Catalog Standard needs no
 * displayName), so a catalog missing one still leads to its server card.
 */
export function ardDiscoveryEntries(
  value: unknown,
): Record<string, unknown>[] | null {
  if (!object(value)) return null;
  if (Object.hasOwn(value, 'entries') && !Array.isArray(value.entries))
    return null;
  return ardEntries(value);
}

/** The urn:air identifier pattern of the ARD entry schema (ard.json). */
const URN_AIR = /^urn:air:[a-zA-Z0-9.-]+(:[a-zA-Z0-9._-]+)+$/u;

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * What an entry lacks by ARD v0.91's entry model, as the method checks it --
 * a urn:air identifier, a displayName, a media type, exactly one of url or
 * data -- or null when it has them all. Only these: the method passes
 * entries the full ard.json schema refuses for its optional terms (a
 * `metadata` holding arrays, 2026-11-19).
 */
export function ardEntryProblem(entry: unknown): string | null {
  if (!object(entry)) return 'not an object';
  if (typeof entry.identifier !== 'string' || !URN_AIR.test(entry.identifier))
    return 'missing a urn:air identifier';
  if (!hasText(entry.displayName)) return 'missing displayName';
  if (!hasText(entry.type)) return 'missing type';
  if ((entry.url === undefined) === (entry.data === undefined))
    return 'needs exactly one of url or data';
  return null;
}

/**
 * What an entry lacks by the AI Catalog Standard's own rules -- an
 * identifier, a type, exactly one of url or inline data -- or null.
 */
export function aiCatalogEntryProblem(entry: unknown): string | null {
  if (!object(entry)) return 'not an object';
  if (!hasText(entry.identifier)) return 'missing identifier';
  if (!hasText(entry.type)) return 'missing type';
  if ((entry.url === undefined) === (entry.data === undefined))
    return 'needs exactly one of url or data';
  return null;
}

/** An entry's label in a detail: its position and identifier. */
export function entryLabel(entry: unknown, index: number): string {
  return object(entry) && typeof entry.identifier === 'string'
    ? `entry[${String(index)}] (${entry.identifier})`
    : `entry[${String(index)}]`;
}

/**
 * The publisher an entry's urn:air identifier names (`urn:air:<host>:...`),
 * or null.
 */
export function urnPublisher(identifier: unknown): string | null {
  if (typeof identifier !== 'string') return null;
  return /^urn:air:([^:]+):/u.exec(identifier)?.[1]?.toLowerCase() ?? null;
}

/**
 * The host an ARD trust identity names, for the three identity forms the
 * method accepts: `did:web:<host>`, an https URL, a `spiffe://<trust domain>`
 * ID. Null for any other form.
 */
function identityHost(identity: string): string | null {
  const didWeb = /^did:web:([^:/?#]+)/u.exec(identity)?.[1];
  // did:web encodes a port as %3A after the host.
  if (didWeb) return (didWeb.split('%3A')[0] ?? '').toLowerCase();
  if (!URL.canParse(identity)) return null;
  const url = new URL(identity);
  return url.protocol === 'https:' || url.protocol === 'spiffe:'
    ? url.hostname.toLowerCase()
    : null;
}

/**
 * Why an entry's trust manifest is not one its own spec accepts, or null
 * when it is; undefined when the entry carries none.
 *
 * An ARD trustManifest needs an identity on the domain of the entry's
 * urn:air publisher, on a valid ARD entry. An AI Catalog `trustManifests`
 * item needs a contributor URI plus a signature, a trust schema, or
 * non-empty attestations, provenance or extensions; a signed one also needs
 * a subject repeating its entry's identifier, type and digest; on an entry
 * with an identifier, a type, and a url or inline data. The member names
 * below (`contributor`, `signature`, `trustSchema`, `attestations`,
 * `provenance`, `extensions`, `subject`, `digest`) are the method's words
 * read as the AI Catalog Standard's property names.
 */
export function trustProblem(
  entry: Record<string, unknown>,
): string | null | undefined {
  const ard = entry.trustManifest ?? entry.TrustManifest;
  const catalog = entry.trustManifests;
  if (ard === undefined && catalog === undefined) return undefined;
  const problems: string[] = [];
  if (ard !== undefined) {
    const publisher = urnPublisher(entry.identifier);
    const host =
      object(ard) && typeof ard.identity === 'string'
        ? identityHost(ard.identity)
        : null;
    if (ardEntryProblem(entry) !== null)
      problems.push('trustManifest on an entry that is not valid ARD');
    else if (!object(ard) || typeof ard.identity !== 'string')
      problems.push('trustManifest has no identity');
    else if (!host || !publisher || !onSite(host, publisher))
      problems.push(
        `trustManifest identity ${ard.identity} is not on ${publisher ?? 'the publisher'}'s domain`,
      );
    else return null;
  }
  if (catalog !== undefined) {
    const items = Array.isArray(catalog) ? catalog : [];
    if (!items.length) problems.push('trustManifests is empty');
    else if (aiCatalogEntryProblem(entry) !== null)
      problems.push('trustManifests on an incomplete catalog entry');
    else
      for (const item of items) {
        const problem = catalogTrustProblem(item, entry);
        if (problem === null) return null;
        problems.push(problem);
      }
  }
  return problems.join('; ');
}

function nonEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (object(value)) return Object.keys(value).length > 0;
  return hasText(value);
}

function catalogTrustProblem(
  item: unknown,
  entry: Record<string, unknown>,
): string | null {
  if (!object(item)) return 'trustManifests item is not an object';
  if (!hasText(item.contributor) || !URL.canParse(item.contributor))
    return 'trustManifests item has no contributor URI';
  if (item.signature !== undefined) {
    const subject = item.subject;
    if (
      !object(subject) ||
      subject.identifier !== entry.identifier ||
      subject.type !== entry.type ||
      !hasText(subject.digest) ||
      (entry.digest !== undefined && subject.digest !== entry.digest)
    )
      return "signed trustManifests item's subject does not repeat its entry's identifier, type and digest";
    return null;
  }
  if (
    item.trustSchema !== undefined ||
    nonEmpty(item.attestations) ||
    nonEmpty(item.provenance) ||
    nonEmpty(item.extensions)
  )
    return null;
  return 'trustManifests item has a contributor but no signature, trust schema, attestations, provenance or extensions';
}
