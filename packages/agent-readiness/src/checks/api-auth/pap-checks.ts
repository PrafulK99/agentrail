import {
  type CaptureBundle,
  type Observation,
} from '@agentrail/readiness-contracts';
import { withoutWww } from '@agentrail/readiness-contracts/site';

import type { CatalogId } from '../../catalog.js';
import { mcpAuthRequired } from '../../domain/site-evidence.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import type { ReasonCode } from '../../remediation/details.js';
import { publicLinkUrl } from '../foundations/links.js';
import {
  body,
  readJson,
  successful,
  unavailable,
} from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  unanswered,
  warning,
  type Verdict,
} from '../outcomes.js';
import { websiteOf } from '../site-reads.js';
import { namedResourceMetadata } from '../agent-interfaces/mcp-auth-checks.js';
import { parseAuthMd } from './auth-md.js';
import { document, httpsUrl, metadata, object, strings } from './metadata.js';
import { wellKnown } from './metadata.js';

/**
 * The Personal Agent Protocol checks (PAP 1.0, personalagentprotocol.org,
 * 14 Nov 2026), as Agentrail's scoring model grades them: each check is a list
 * of requirements, each met, not met, advised, not applicable or not
 * measured. A site with no /.well-known/poppy.json is not applicable to any
 * of them: absence never costs anything.
 */

type Json = Record<string, unknown>;
type RowOutcome = 'pass' | 'fail' | 'advice' | 'na' | 'not_measured';
interface Row {
  readonly outcome: RowOutcome;
  readonly note: string;
}
const PATH = '/.well-known/poppy.json';
/** The scopes OpenID Connect defines; they need no description. */
const OIDC_SCOPES = new Set([
  'openid',
  'profile',
  'email',
  'address',
  'phone',
  'offline_access',
]);
const MEDIATED_GRANT =
  'https://personalagentprotocol.org/grant/mediated-sign-in';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

const pass = (note: string): Row => ({ outcome: 'pass', note });
const fail = (note: string): Row => ({ outcome: 'fail', note });
const na = (note: string): Row => ({ outcome: 'na', note });
const unmeasured = (note: string): Row => ({ outcome: 'not_measured', note });
const advice = (note: string): Row => ({ outcome: 'advice', note });
const check = (ok: boolean, met: string, unmet: string): Row =>
  ok ? pass(met) : fail(unmet);

const lower = (value: string) => value.toLowerCase();
/** The domain part of an https URL lowercased: RFC 3986 §6.2.2.1. */
const hostLowered = (url: string) =>
  url.replace(/^https:\/\/[^/?#]+/i, (origin) => origin.toLowerCase());

/** One version PAP published, as major and minor. */
interface Version {
  readonly text: string;
  readonly major: number;
  readonly minor: number;
}
function version(value: unknown): Version | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d+)\.(\d+)$/.exec(value);
  if (!match) return null;
  const major = Number(match[1]),
    minor = Number(match[2]);
  // Drafts 0.1 to 0.4, and 1.0 with any later 1.x (spec 3.4: compatible).
  return (major === 0 && minor >= 1 && minor <= 4) || major === 1
    ? { text: value, major, minor }
    : null;
}
/** Drafts 0.1 and 0.2 name the issuer in poppy.json; later ones do not. */
const issuerInFile = (v: Version | null) => v?.major === 0 && v.minor < 3;
/** From Draft 0.4 extensions are lists, and supported_versions exists. */
const listsExtensions = (v: Version | null) =>
  !v || v.major === 1 || v.minor >= 4;

interface Pap {
  readonly file: Observation;
  readonly doc: Json;
  readonly version: Version | null;
  /** organization.domain, lowercased, or null when the file names none. */
  readonly domain: string | null;
  /** Found only on the www or apex sibling of the host the scan asked. */
  readonly sibling: boolean;
}
type Found =
  | { readonly kind: 'none'; readonly evidence: readonly Observation[] }
  | {
      readonly kind: 'unread';
      readonly file?: Observation;
      readonly cause: string;
    }
  | { readonly kind: 'unusable'; readonly file: Observation }
  | { readonly kind: 'found'; readonly pap: Pap };

const sitePoppy = (o: Observation) =>
  metadata(o)?.operation === 'pap.discovery' &&
  metadata(o)?.expectedIdentifier === null &&
  new URL(o.requestedUrl).pathname === PATH;

/** The site's own poppy.json: on the host asked, else on its sibling. */
function findPoppy(bundle: CaptureBundle): Found {
  const asked = new URL(websiteOf(bundle).url).origin;
  const landed = new URL(entryPage(bundle)?.finalUrl ?? asked).origin;
  const at = (origin: string) =>
    bundle.observations.find(
      (o) => sitePoppy(o) && new URL(o.requestedUrl).origin === origin,
    );
  const own = at(asked);
  // Only the asked host's www or apex form is its sibling, as the method
  // tries it; a homepage that landed elsewhere is another site.
  const bare = (origin: string) => withoutWww(new URL(origin).host);
  const other =
    landed !== asked && bare(landed) === bare(asked) ? at(landed) : undefined;
  if (!own && !other)
    return { kind: 'unread', cause: 'collection.not_observed' };
  const file =
    own && successful(own) ? own : other && successful(other) ? other : null;
  if (!file) {
    const blocked = [own, other].find((o) => o && unavailable(o));
    if (blocked)
      return {
        kind: 'unread',
        file: blocked,
        cause: unavailable(blocked) ?? '',
      };
    return {
      kind: 'none',
      evidence: [own, other].filter((o): o is Observation => !!o),
    };
  }
  const json = readJson(body(file));
  if (!json || !object(json.value)) return { kind: 'unusable', file };
  const organization = json.value.organization;
  return {
    kind: 'found',
    pap: {
      file,
      doc: json.value,
      version: version(json.value.protocol_version),
      domain:
        object(organization) && typeof organization.domain === 'string'
          ? lower(organization.domain)
          : null,
      sibling: file !== own,
    },
  };
}

/** A JSON object a metadata read answered with, read whatever its type. */
function jsonOf(o: Observation | undefined): Json | null {
  if (!o || !successful(o)) return null;
  const json = readJson(body(o));
  return json && object(json.value) ? json.value : null;
}
const read = (
  bundle: CaptureBundle,
  operation: string,
  match: (o: Observation) => boolean,
) =>
  bundle.observations.find(
    (o) => metadata(o)?.operation === operation && match(o),
  );

/** The protected resource metadata at an origin's well-known address. */
const resourceMetadata = (bundle: CaptureBundle, origin: string) =>
  read(
    bundle,
    'oauth.protected-resource',
    (o) => o.requestedUrl === wellKnown(origin, 'oauth.protected-resource'),
  );

type Issuer =
  | {
      readonly kind: 'none';
      readonly note: string;
      readonly evidence: readonly Observation[];
    }
  | {
      readonly kind: 'found';
      readonly issuer: string;
      readonly note: string;
      readonly evidence: readonly Observation[];
      readonly resource: Json | null;
    }
  | {
      readonly kind: 'invalid';
      readonly note: string;
      readonly evidence: readonly Observation[];
    }
  | {
      readonly kind: 'unread';
      readonly note: string;
      readonly evidence: readonly Observation[];
    };

/**
 * The Company's OAuth issuer: from the domain's protected resource metadata
 * from Draft 0.3 (spec 3.2), from auth.issuer before it.
 */
function issuerOf(bundle: CaptureBundle, pap: Pap): Issuer {
  const auth = object(pap.doc.auth) ? pap.doc.auth : {};
  const named = typeof auth.issuer === 'string' ? auth.issuer : null;
  if (issuerInFile(pap.version))
    return named
      ? {
          kind: 'found',
          issuer: named,
          note: `issuer ${named}, from auth.issuer`,
          evidence: [],
          resource: null,
        }
      : { kind: 'none', note: 'auth.issuer is not set', evidence: [] };
  if (!pap.domain)
    return {
      kind: 'invalid',
      note: 'no organization.domain to find the issuer from',
      evidence: [],
    };
  const origin = `https://${pap.domain}`;
  const file = resourceMetadata(bundle, origin);
  const url = wellKnown(origin, 'oauth.protected-resource');
  if (!file || file.response.status === null)
    return {
      kind: 'unread',
      note: `${url} was not read`,
      evidence: file ? [file] : [],
    };
  const status = file.response.status;
  if (file.state === 'blocked' || status === 401 || status === 403)
    return {
      kind: 'unread',
      note: `${url} refused the scan`,
      evidence: [file],
    };
  if (status === 404 || file.state === 'missing')
    return { kind: 'none', note: `${url} answers 404`, evidence: [file] };
  const doc = jsonOf(file);
  if (!doc)
    return {
      kind: 'invalid',
      note: `${url} answered HTTP ${String(status)}, not protected resource metadata`,
      evidence: [file],
    };
  if (typeof doc.resource !== 'string' || hostLowered(doc.resource) !== origin)
    return {
      kind: 'invalid',
      note: `${url} names resource ${String(doc.resource)}, not ${origin}`,
      evidence: [file],
    };
  const servers = strings(doc.authorization_servers)
    ? doc.authorization_servers
    : [];
  if (!servers.length)
    return {
      kind: 'none',
      note: `${url} lists no authorization server`,
      evidence: [file],
    };
  const issuer = servers.length === 1 ? servers[0] : named;
  if (!issuer)
    return {
      kind: 'invalid',
      note: `${url} lists ${String(servers.length)} authorization servers and auth.issuer names none of them`,
      evidence: [file],
    };
  if ((named && named !== issuer) || !servers.includes(issuer))
    return {
      kind: 'invalid',
      note: `auth.issuer ${String(named)} is not the authorization server ${url} lists`,
      evidence: [file],
    };
  return {
    kind: 'found',
    issuer,
    note: `issuer ${issuer}, from ${url}`,
    evidence: [file],
    resource: doc,
  };
}

/** The issuer's RFC 8414 metadata, as the scan read it. */
const issuerMetadata = (bundle: CaptureBundle, issuer: string) =>
  read(
    bundle,
    'oauth.authorization-server',
    (o) => o.requestedUrl === wellKnown(issuer, 'oauth.authorization-server'),
  );

/** Whether the file asks agents to sign in. */
function asksForSignIn(pap: Pap): boolean {
  const auth = object(pap.doc.auth) ? pap.doc.auth : {};
  const protocols =
    object(pap.doc.agent) && Array.isArray(pap.doc.agent.protocols)
      ? pap.doc.agent.protocols
      : [];
  return (
    typeof auth.issuer === 'string' ||
    protocols.some((p) => object(p) && p.access === 'signed_in') ||
    (object(pap.doc.extensions) && 'mediated-sign-in' in pap.doc.extensions)
  );
}
/** Sign-in is offered: an issuer, and auth.disabled not set. */
function offersSignIn(pap: Pap, issuer: Issuer): boolean {
  const auth = object(pap.doc.auth) ? pap.doc.auth : {};
  return issuer.kind === 'found' && auth.disabled !== true;
}

/** Every string in the document that is written as an absolute URL. */
function urls(value: unknown): string[] {
  if (typeof value === 'string')
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(urls);
  if (object(value)) return Object.values(value).flatMap(urls);
  return [];
}
/** The API entries of the file, of one type. */
function apis(pap: Pap, type: string): string[] {
  return (Array.isArray(pap.doc.apis) ? pap.doc.apis : []).flatMap((api) =>
    object(api) && api.type === type && typeof api.url === 'string'
      ? [api.url]
      : [],
  );
}
/** The MCP handshake the scan made with a server the file lists. */
const mcpServer = (bundle: CaptureBundle, url: string) =>
  read(bundle, 'mcp.runtime', (o) => o.requestedUrl === publicLinkUrl(url));

/** How the requirements read: the verdict and its reason. */
function verdictOf(
  rows: readonly Row[],
  failed: Verdict = FAILED,
): { verdict: Verdict; reason: ReasonCode } {
  const has = (outcome: RowOutcome) => rows.some((r) => r.outcome === outcome);
  if (has('fail'))
    return {
      verdict: failed,
      reason: failed === FAILED ? 'pap.unmet' : 'pap.disagrees',
    };
  if (has('advice')) return { verdict: warning(1), reason: 'pap.advisory' };
  if (has('pass')) return { verdict: PASSED, reason: 'pap.met' };
  if (has('not_measured'))
    return { verdict: COULDNT_CHECK, reason: 'pap.not_measured' };
  return { verdict: NOT_APPLICABLE, reason: 'pap.not_applicable' };
}
function detailsOf(rows: readonly Row[], pap: Pap) {
  const notes = (outcome: RowOutcome) =>
    rows.filter((r) => r.outcome === outcome).map((r) => r.note);
  const details: Record<string, string | number> = {
    met: notes('pass').length,
    version:
      typeof pap.doc.protocol_version === 'string'
        ? pap.doc.protocol_version
        : '',
  };
  for (const [key, outcome] of [
    ['failed', 'fail'],
    ['advice', 'advice'],
    ['not_measured', 'not_measured'],
    ['not_applicable', 'na'],
  ] as const) {
    const list = notes(outcome);
    if (list.length) details[key] = list.join('; ');
  }
  return details;
}
function outcome(
  id: CatalogId,
  pap: Pap,
  rows: readonly Row[],
  evidence: readonly Observation[],
  failed: Verdict = FAILED,
): CheckOutcome {
  const { verdict, reason } = verdictOf(rows, failed);
  return judged(id, verdict, reason, [pap.file, ...new Set(evidence)], {
    details: detailsOf(rows, pap),
  });
}

/** Each PAP check runs on the site's poppy.json; without one it does not apply. */
function papCheck(
  id: CatalogId,
  run: (bundle: CaptureBundle, pap: Pap) => CheckOutcome,
): Check {
  return ({ bundle }) => {
    const found = findPoppy(bundle);
    if (found.kind === 'none')
      return judged(
        id,
        NOT_APPLICABLE,
        'pap.none',
        found.evidence,
        found.evidence.length ? {} : unanswered(bundle, PATH),
      );
    if (found.kind === 'unread')
      return judged(
        id,
        COULDNT_CHECK,
        'pap.unreadable',
        found.file ? [found.file] : [],
        {
          details: { cause: found.cause },
          ...(found.file ? {} : unanswered(bundle, PATH)),
        },
      );
    if (found.kind === 'unusable')
      return id === 'pap-discovery'
        ? judged(id, FAILED, 'pap.unmet', [found.file], {
            details: {
              met: 0,
              failed: `${found.file.finalUrl} is not a JSON object`,
            },
          })
        : judged(id, NOT_APPLICABLE, 'pap.unusable', [found.file]);
    return run(bundle, found.pap);
  };
}

export const papDiscovery = papCheck('pap-discovery', (bundle, pap) => {
  const { file, doc } = pap;
  const final = new URL(file.finalUrl);
  const rows: Row[] = [];
  rows.push(
    check(
      final.protocol === 'https:',
      `served at ${file.finalUrl}`,
      `served at ${file.finalUrl}, not over HTTPS`,
    ),
  );
  const hops =
    object(file.payload) && Array.isArray(file.payload.redirects)
      ? file.payload.redirects.filter(object)
      : [];
  const insecure = hops.find(
    (hop) => typeof hop.toUrl === 'string' && !hop.toUrl.startsWith('https://'),
  );
  rows.push(
    insecure
      ? fail(`a redirect leads to ${String(insecure.toUrl)}, not an HTTPS URL`)
      : !issuerInFile(pap.version) && (final.pathname !== PATH || final.search)
        ? fail(`the redirect ends at ${file.finalUrl}, not at ${PATH}`)
        : pass(
            hops.length
              ? `${String(hops.length)} redirect(s), ending at ${PATH}`
              : 'no redirects',
          ),
  );
  rows.push(pass('a JSON object'));
  rows.push(
    pap.version
      ? pass(
          `protocol_version ${pap.version.text}${pap.version.major === 0 ? ' (advice: agents on 1.0, the latest published version, will not use this file: move to 1.0 or list a 1.0 document in supported_versions)' : ''}`,
        )
      : fail(
          doc.protocol_version === undefined
            ? 'protocol_version is missing'
            : `protocol_version ${JSON.stringify(doc.protocol_version)} is not a published PAP version`,
        ),
  );
  const organization = object(doc.organization) ? doc.organization : null;
  // Draft 0.1 compared the requested host, a leading www. ignored; later
  // drafts the host that served the file, with its port when not 443.
  const served = lower(final.host);
  const domainOk =
    pap.domain !== null &&
    (pap.version?.major === 0 && pap.version.minor === 1
      ? withoutWww(pap.domain) ===
        withoutWww(lower(new URL(websiteOf(bundle).url).host))
      : pap.domain === served);
  rows.push(
    !organization ||
      typeof organization.name !== 'string' ||
      !organization.name.trim()
      ? fail('organization.name is missing')
      : check(
          domainOk,
          `organization.domain ${String(pap.domain)}`,
          `organization.domain ${String(pap.domain)} is not ${served}, the host that served the file`,
        ),
  );
  const interfaces = (['agent', 'apis', 'web'] as const).filter(
    (key) => doc[key] !== undefined,
  );
  rows.push(
    check(
      interfaces.length > 0,
      `interfaces: ${interfaces.join(', ')}`,
      'names no interface (agent, apis or web)',
    ),
  );
  const issuer = issuerOf(bundle, pap);
  const evidence = [...issuer.evidence];
  if (issuerInFile(pap.version)) {
    const web = object(doc.web) ? doc.web : {};
    const needs =
      doc.agent !== undefined ||
      doc.apis !== undefined ||
      doc.feedback !== undefined ||
      web.browser_session_endpoint !== undefined;
    rows.push(
      issuer.kind === 'found'
        ? pass(issuer.note)
        : needs
          ? fail(
              'auth.issuer is not set, and the file lists an interface that needs it',
            )
          : na('no interface needs auth.issuer'),
    );
  } else
    rows.push(
      issuer.kind === 'found'
        ? pass(issuer.note)
        : issuer.kind === 'none'
          ? asksForSignIn(pap)
            ? fail(`no issuer (${issuer.note}), yet the file asks for sign-in`)
            : pass(`no issuer (${issuer.note}); the file asks for no sign-in`)
          : issuer.kind === 'invalid'
            ? fail(issuer.note)
            : unmeasured(issuer.note),
    );
  const insecureUrls = urls(doc).filter((url) => !url.startsWith('https://'));
  rows.push(
    check(
      !insecureUrls.length,
      'every URL is https',
      `not https: ${insecureUrls.join(', ')}`,
    ),
  );
  if (pap.sibling)
    rows.push(
      advice(
        `found only on ${final.host}, not on ${new URL(websiteOf(bundle).url).host}, the host asked`,
      ),
    );
  const versions = doc.supported_versions;
  if (versions !== undefined && listsExtensions(pap.version)) {
    const entries = object(versions) ? Object.entries(versions) : null;
    const wrong = (entries ?? []).filter(
      ([, url]) => !httpsUrl(url) || lower(new URL(url).host) !== served,
    );
    rows.push(
      !entries
        ? fail('supported_versions is not a map of version to URL')
        : wrong.length
          ? fail(
              `supported_versions links ${wrong.map(([v]) => v).join(', ')} off ${served} or not over https`,
            )
          : unmeasured(
              `the ${String(entries.length)} document(s) supported_versions links to are not read by this scan`,
            ),
    );
  }
  return outcome('pap-discovery', pap, rows, evidence);
});

export const papIssuerBinding = papCheck(
  'pap-issuer-binding',
  (bundle, pap) => {
    const issuer = issuerOf(bundle, pap);
    if (issuer.kind === 'unread')
      return outcome(
        'pap-issuer-binding',
        pap,
        [unmeasured(issuer.note)],
        issuer.evidence,
      );
    if (issuer.kind !== 'found')
      return outcome(
        'pap-issuer-binding',
        pap,
        [na(`no issuer to bind (${issuer.note})`)],
        issuer.evidence,
      );
    const evidence = [...issuer.evidence];
    const url = wellKnown(issuer.issuer, 'oauth.authorization-server');
    const file = issuerMetadata(bundle, issuer.issuer);
    if (file) evidence.push(file);
    if (
      !file ||
      file.response.status === null ||
      file.state === 'blocked' ||
      [401, 403].includes(file.response.status)
    )
      return outcome(
        'pap-issuer-binding',
        pap,
        [unmeasured(`${url} was not read`)],
        evidence,
      );
    const as = jsonOf(file);
    if (!as)
      return outcome(
        'pap-issuer-binding',
        pap,
        [
          fail(
            `${url} answered HTTP ${String(file.response.status)}, not RFC 8414 metadata`,
          ),
        ],
        evidence,
      );
    const rows: Row[] = [pass(url)];
    rows.push(
      check(
        as.issuer === issuer.issuer,
        `issuer ${issuer.issuer}`,
        `the metadata names issuer ${String(as.issuer)}, not ${issuer.issuer}`,
      ),
    );
    const domain = `https://${String(pap.domain)}`;
    if (issuerInFile(pap.version)) {
      const listed = strings(as.poppy_domains)
        ? as.poppy_domains.map(lower)
        : [];
      rows.push(
        check(
          listed.includes(String(pap.domain)),
          `poppy_domains includes ${String(pap.domain)}`,
          `poppy_domains does not list ${String(pap.domain)}`,
        ),
      );
    } else {
      const resources = strings(as.protected_resources)
        ? as.protected_resources
        : [];
      rows.push(
        check(
          resources.map(hostLowered).includes(domain),
          `protected_resources includes ${domain}`,
          `protected_resources does not list ${domain}`,
        ),
      );
      const bad = resources.filter((r) => !httpsUrl(r));
      rows.push(
        check(
          !bad.length,
          `every protected_resources entry (${String(resources.length)}) is an https URL with no fragment`,
          `not an https URL without a fragment: ${bad.join(', ')}`,
        ),
      );
    }
    const grants = strings(as.grant_types_supported)
      ? as.grant_types_supported
      : [];
    const missing = [
      ...(httpsUrl(as.token_endpoint) ? [] : ['token_endpoint']),
      ...(httpsUrl(as.revocation_endpoint) ? [] : ['revocation_endpoint']),
      ...(grants.includes('refresh_token')
        ? []
        : ['refresh_token in grant_types_supported']),
      ...(grants.includes('authorization_code') &&
      !httpsUrl(as.authorization_endpoint)
        ? ['authorization_endpoint']
        : []),
      ...(grants.includes(DEVICE_GRANT) &&
      !httpsUrl(as.device_authorization_endpoint)
        ? ['device_authorization_endpoint']
        : []),
    ];
    rows.push(
      check(
        !missing.length,
        'token_endpoint, revocation_endpoint, the sign-in endpoints its grants need; grant_types_supported includes refresh_token',
        `missing: ${missing.join(', ')}`,
      ),
    );
    if (
      pap.version?.major === 1 &&
      as.require_pushed_authorization_requests === true
    )
      rows.push(
        check(
          httpsUrl(as.pushed_authorization_request_endpoint),
          'pushed_authorization_request_endpoint is an https URL',
          'require_pushed_authorization_requests is true with no https pushed_authorization_request_endpoint',
        ),
      );
    const methods = strings(as.token_endpoint_auth_methods_supported)
      ? as.token_endpoint_auth_methods_supported
      : [];
    if (methods.includes('private_key_jwt')) {
      const algs = strings(as.token_endpoint_auth_signing_alg_values_supported)
        ? as.token_endpoint_auth_signing_alg_values_supported
        : null;
      const needed = pap.version?.major === 1 ? ['ES256', 'PS384'] : ['ES256'];
      rows.push(
        check(
          !!algs &&
            needed.every((a) => algs.includes(a)) &&
            !algs.includes('none'),
          `token_endpoint_auth_signing_alg_values_supported lists ${needed.join(' and ')}`,
          `private_key_jwt is listed, but token_endpoint_auth_signing_alg_values_supported ${algs ? `is ${algs.join(', ')}` : 'is missing'}; it must list ${needed.join(' and ')} and never none`,
        ),
      );
    }
    if (strings(as.code_challenge_methods_supported)) {
      const pkce = as.code_challenge_methods_supported;
      rows.push(
        pkce.length === 1 && pkce[0] === 'S256'
          ? pass('PKCE methods: S256')
          : advice(`PKCE methods: ${pkce.join(', ')}; list only S256`),
      );
    }
    // Every other domain the issuer lists that serves a poppy.json selects
    // the same issuer through its own protected resource metadata (spec 3.2).
    const others = bundle.observations.filter(
      (o) =>
        metadata(o)?.operation === 'pap.discovery' &&
        metadata(o)?.expectedIdentifier === issuer.issuer &&
        successful(o),
    );
    const selected: string[] = [],
      wrong: string[] = [],
      unread: string[] = [];
    for (const other of others) {
      const host = new URL(other.requestedUrl).host;
      const prm = resourceMetadata(bundle, `https://${host}`);
      if (prm) evidence.push(prm);
      const doc = jsonOf(prm);
      if (!prm || prm.response.status === null || prm.state === 'blocked')
        unread.push(host);
      else if (
        doc &&
        strings(doc.authorization_servers) &&
        doc.authorization_servers.includes(issuer.issuer)
      )
        selected.push(host);
      else wrong.push(host);
    }
    if (wrong.length)
      rows.push(
        fail(
          `${wrong.join(', ')} do not select ${issuer.issuer} in their protected resource metadata`,
        ),
      );
    else if (selected.length)
      rows.push(pass(`${selected.join(', ')} select the same issuer`));
    if (unread.length)
      rows.push(
        unmeasured(
          `the protected resource metadata of ${unread.join(', ')} was not read`,
        ),
      );
    return outcome('pap-issuer-binding', pap, rows, evidence);
  },
);

/** The scopes each security scheme of an OpenAPI document describes. */
function openApiScopes(doc: unknown): string[] {
  if (
    !object(doc) ||
    !object(doc.components) ||
    !object(doc.components.securitySchemes)
  )
    return [];
  return Object.values(doc.components.securitySchemes).flatMap((scheme) =>
    object(scheme) && object(scheme.flows)
      ? Object.values(scheme.flows).flatMap((flow) =>
          object(flow) && object(flow.scopes) ? Object.keys(flow.scopes) : [],
        )
      : [],
  );
}

export const papAuthConfig = papCheck('pap-auth-config', (bundle, pap) => {
  const { doc } = pap;
  const auth = object(doc.auth) ? doc.auth : {};
  const web = object(doc.web) ? doc.web : {};
  const extensions = object(doc.extensions) ? doc.extensions : null;
  const issuer = issuerOf(bundle, pap);
  const evidence = [...issuer.evidence];
  const asFile =
    issuer.kind === 'found' ? issuerMetadata(bundle, issuer.issuer) : undefined;
  if (asFile) evidence.push(asFile);
  const as = jsonOf(asFile);
  const rows: Row[] = [];
  if (auth.scopes === undefined) rows.push(na('no auth.scopes'));
  else {
    const scopes = object(auth.scopes) ? Object.entries(auth.scopes) : null;
    rows.push(
      check(
        !!scopes && scopes.every(([, d]) => typeof d === 'string'),
        `auth.scopes describes ${String(scopes?.length ?? 0)} scope(s)`,
        'auth.scopes is not a map of scope name to description',
      ),
    );
  }
  if (auth.scope_hints !== undefined) {
    const hints = object(auth.scope_hints)
      ? Object.entries(auth.scope_hints)
      : null;
    const bad = (hints ?? []).filter(
      ([, h]) =>
        !object(h) ||
        !['none', 'reversible', 'irreversible'].includes(String(h.changes)) ||
        typeof h.personal_data !== 'boolean',
    );
    rows.push(
      !hints
        ? fail('auth.scope_hints is not a map of scope name to hint')
        : check(
            !bad.length,
            `auth.scope_hints: ${String(hints.length)} well formed`,
            `auth.scope_hints for ${bad.map(([s]) => s).join(', ')} need a changes value (none, reversible or irreversible) and a boolean personal_data`,
          ),
    );
  }
  const entries = (name: string): Json[] | null => {
    const value = extensions?.[name];
    if (value === undefined) return null;
    if (listsExtensions(pap.version))
      return Array.isArray(value) ? value.filter(object) : [];
    return object(value) ? [value] : [];
  };
  const mediated = entries('mediated-sign-in');
  if (!mediated) rows.push(na('no Mediated Sign-In extension'));
  else {
    const one = mediated.find((e) => e.version === '1');
    const fields = one && Array.isArray(one.fields) ? one.fields : null;
    const problems = [
      ...(!one ? ['no version 1 entry'] : []),
      ...(one &&
      (!fields ||
        !fields.every(
          (f) =>
            object(f) &&
            typeof f.name === 'string' &&
            typeof f.label === 'string' &&
            typeof f.secret === 'boolean',
        ))
        ? ['fields need name, label and secret']
        : []),
      ...(one && one.scopes === undefined ? ['no scopes'] : []),
      ...(auth.disabled === true ? ['auth.disabled is set'] : []),
      ...(as &&
      !(
        strings(as.grant_types_supported) &&
        as.grant_types_supported.includes(MEDIATED_GRANT)
      )
        ? [`the issuer's grant_types_supported lacks ${MEDIATED_GRANT}`]
        : []),
    ];
    rows.push(
      check(
        !problems.length,
        'Mediated Sign-In is well formed',
        `Mediated Sign-In: ${problems.join('; ')}`,
      ),
    );
    if (!as && issuer.kind === 'found')
      rows.push(
        unmeasured(
          "the issuer's metadata was not read, so its Mediated Sign-In grant is not checked",
        ),
      );
  }
  if (extensions === null)
    rows.push(
      doc.extensions === undefined
        ? na('no extensions')
        : fail('extensions is not a map of name to entries'),
    );
  else {
    const named = Object.keys(extensions);
    const badName = named.filter(
      (name) =>
        !/^[a-z0-9][a-z0-9-]*$/.test(name) &&
        !/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/[A-Za-z0-9._-]+$/.test(name),
    );
    const badVersion = named.filter((name) => {
      const value = extensions[name];
      const list = listsExtensions(pap.version) ? value : [value];
      return (
        !Array.isArray(list) ||
        !list.length ||
        !list.every((e) => object(e) && typeof e.version === 'string')
      );
    });
    rows.push(
      check(
        !badName.length && !badVersion.length,
        `extensions: ${named.join(', ')}`,
        [
          ...(badName.length
            ? [
                `not a plain name or one prefixed with a domain: ${badName.join(', ')}`,
              ]
            : []),
          ...(badVersion.length
            ? [
                `${listsExtensions(pap.version) ? 'not a list of entries each with a version' : 'not an entry with a version'}: ${badVersion.join(', ')}`,
              ]
            : []),
        ].join('; '),
      ),
    );
  }
  const operations = entries('operations');
  if (!operations) rows.push(na('operations extension not advertised'));
  else {
    const wanted = listsExtensions(pap.version) ? '3' : '2';
    const withEndpoint = operations.some((e) => e.endpoint !== undefined);
    const problems = [
      ...(operations.some((e) => e.version === wanted)
        ? []
        : [`no version ${wanted} entry`]),
      ...(withEndpoint &&
      listsExtensions(pap.version) &&
      web.browser_session_endpoint === undefined
        ? [
            'an endpoint for website operations needs web.browser_session_endpoint',
          ]
        : []),
      ...(withEndpoint &&
      listsExtensions(pap.version) &&
      !entries('browser-control')
        ? ['browser-control is not listed with it']
        : []),
    ];
    rows.push(
      check(
        !problems.length,
        `operations version ${wanted}`,
        `operations: ${problems.join('; ')}`,
      ),
    );
  }
  const flags = [
    ...(web.disabled === true
      ? [
          doc.agent === undefined && doc.apis === undefined
            ? 'web.disabled is set without agent or apis'
            : web.browser_session_endpoint !== undefined
              ? 'web.disabled is set with web.browser_session_endpoint'
              : null,
        ]
      : []),
    ...(web.unscoped === true
      ? [
          web.browser_session_endpoint === undefined
            ? 'web.unscoped is set without web.browser_session_endpoint'
            : null,
        ]
      : []),
    ...(auth.disabled === true
      ? [
          object(doc.agent) &&
          Array.isArray(doc.agent.protocols) &&
          doc.agent.protocols.some((p) => object(p) && p.access === 'signed_in')
            ? 'auth.disabled is set with signed_in access'
            : null,
        ]
      : []),
  ];
  if (!flags.length)
    rows.push(
      na('neither auth.disabled nor web.disabled nor web.unscoped is set'),
    );
  else {
    const wrong = flags.filter((f): f is string => f !== null);
    rows.push(
      check(
        !wrong.length,
        'auth.disabled, web.disabled and web.unscoped are set as the spec allows',
        wrong.join('; '),
      ),
    );
  }
  if (offersSignIn(pap, issuer)) {
    const resource = issuer.kind === 'found' ? issuer.resource : null;
    const offered = new Set([
      ...(as && strings(as.scopes_supported) ? as.scopes_supported : []),
      ...(resource && strings(resource.scopes_supported)
        ? resource.scopes_supported
        : []),
    ]);
    if (!as && !resource?.scopes_supported)
      rows.push(
        unmeasured(
          "the issuer's metadata was not read, so its scopes are not checked",
        ),
      );
    else {
      rows.push(
        offered.size
          ? pass(`scopes_supported lists ${String(offered.size)} scope(s)`)
          : advice(
              'no scopes_supported in the issuer metadata or the protected resource metadata',
            ),
      );
      const described = new Set([
        ...(object(auth.scopes) ? Object.keys(auth.scopes) : []),
        ...apis(pap, 'openapi').flatMap((url) => {
          const o = read(
            bundle,
            'api.description',
            (x) => x.requestedUrl === publicLinkUrl(url),
          );
          return o && successful(o)
            ? openApiScopes(document(o, true).value)
            : [];
        }),
      ]);
      const undescribed = [...offered].filter(
        (s) => !OIDC_SCOPES.has(s) && !described.has(s),
      );
      rows.push(
        !undescribed.length
          ? pass('every offered scope is described')
          : entries('ucp')
            ? unmeasured(
                `${String(undescribed.length)} offered scope(s) not described in auth.scopes or a listed OpenAPI document; the file lists the UCP extension, whose profile may describe them, and this check does not read it`,
              )
            : advice(
                `offered scopes not described in auth.scopes or a listed OpenAPI document: ${undescribed.join(', ')}`,
              ),
      );
      if (web.browser_session_endpoint !== undefined)
        rows.push(
          check(
            offered.has('poppy:browser-sign-in'),
            'scopes_supported includes poppy:browser-sign-in',
            'web.browser_session_endpoint is listed, but no scopes_supported includes poppy:browser-sign-in',
          ),
        );
    }
  } else rows.push(na('no sign-in offered'));
  return outcome('pap-auth-config', pap, rows, evidence);
});

/** An address with no path names its root: "https://a.example" is "https://a.example/". */
const withRootPath = (value: string) =>
  value.replace(/^(https:\/\/[^/?#]+)(?=[?#]|$)/, '$1/');

export const papInterfaces = papCheck('pap-interfaces', (bundle, pap) => {
  const { doc } = pap;
  const issuer = issuerOf(bundle, pap);
  const evidence: Observation[] = [...issuer.evidence];
  const rows: Row[] = [];
  if (doc.agent === undefined) rows.push(na('no agent'));
  else {
    const protocols =
      object(doc.agent) && Array.isArray(doc.agent.protocols)
        ? doc.agent.protocols
        : null;
    const describe = pap.version?.major === 1;
    const bad = (protocols ?? []).filter(
      (p) =>
        !object(p) ||
        typeof p.type !== 'string' ||
        !httpsUrl(p.endpoint) ||
        (describe && typeof p.description !== 'string') ||
        (p.access === 'signed_in' && !offersSignIn(pap, issuer)),
    );
    rows.push(
      !protocols || !protocols.length
        ? fail('agent.protocols lists no conversation protocol')
        : check(
            !bad.length,
            `${String(protocols.length)} agent protocol(s)`,
            `${String(bad.length)} agent protocol(s) lack a type, an https endpoint${describe ? ', a description' : ''}, or set signed_in access with no sign-in offered`,
          ),
    );
  }
  if (doc.apis === undefined) rows.push(na('no apis'));
  else {
    const list = Array.isArray(doc.apis) ? doc.apis : null;
    const bad = (list ?? []).filter(
      (a) =>
        !object(a) ||
        typeof a.type !== 'string' ||
        !httpsUrl(a.url) ||
        typeof a.description !== 'string',
    );
    rows.push(
      !list
        ? fail('apis is not a list')
        : check(
            !bad.length,
            `${String(list.length)} API(s)`,
            `${String(bad.length)} API(s) lack a type, an https url or a description`,
          ),
    );
  }
  const openapi = apis(pap, 'openapi');
  if (!openapi.length) rows.push(na('no openapi entries'));
  for (const url of openapi) {
    const o = read(
      bundle,
      'api.description',
      (x) => x.requestedUrl === publicLinkUrl(url),
    );
    if (o) evidence.push(o);
    if (!o || o.response.status === null || unavailable(o)) {
      rows.push(unmeasured(`${url} was not read`));
      continue;
    }
    const parsed = successful(o) ? document(o, true) : null;
    const value =
      parsed && !parsed.reason && object(parsed.value)
        ? parsed.value.openapi
        : undefined;
    rows.push(
      check(
        typeof value === 'string' && /^3\.[01]\./.test(value),
        `${url} is OpenAPI ${String(value)}`,
        `${url} ${successful(o) ? 'is not an OpenAPI 3.0 or 3.1 document' : `answered HTTP ${String(o.response.status)}`}`,
      ),
    );
  }
  const mcp = apis(pap, 'mcp');
  if (!mcp.length) rows.push(na('no mcp entries'));
  for (const url of mcp) {
    const server = mcpServer(bundle, url);
    const named = server
      ? namedResourceMetadata(
          server.response.headers.find((h) => h.name === 'www-authenticate')
            ?.value,
        )
      : null;
    const prm = read(
      bundle,
      'oauth.protected-resource',
      (o) =>
        o.requestedUrl === named ||
        o.requestedUrl === wellKnown(url, 'oauth.protected-resource'),
    );
    for (const o of [server, prm]) if (o) evidence.push(o);
    const doc = jsonOf(prm);
    const gated = !!server && mcpAuthRequired(server);
    if (!doc && !gated) {
      rows.push(
        server && server.response.status !== null
          ? na(
              `${url} asks for no sign-in and publishes no protected resource metadata`,
            )
          : unmeasured(`${url} was not reached`),
      );
      continue;
    }
    if (!doc) {
      rows.push(
        prm && prm.response.status === null
          ? unmeasured(`the protected resource metadata of ${url} was not read`)
          : fail(
              `${url} asks for sign-in but publishes no protected resource metadata`,
            ),
      );
      continue;
    }
    const problems = [
      ...(typeof doc.resource === 'string' &&
      withRootPath(doc.resource) === withRootPath(url)
        ? []
        : [`its resource is ${String(doc.resource)}, not ${url}`]),
      ...(issuer.kind !== 'found'
        ? ['the site has no issuer for it to name']
        : strings(doc.authorization_servers) &&
            doc.authorization_servers.includes(issuer.issuer)
          ? []
          : [`its authorization_servers does not include ${issuer.issuer}`]),
    ];
    rows.push(
      check(
        !problems.length,
        `${url} names its url and the PAP issuer`,
        `${url}: ${problems.join('; ')}`,
      ),
    );
  }
  if (doc.tasks !== undefined && listsExtensions(pap.version))
    rows.push(
      check(
        object(doc.tasks) && httpsUrl(doc.tasks.endpoint),
        'tasks.endpoint is an https URL',
        'tasks needs an https endpoint',
      ),
    );
  else if (doc.excluded_tasks !== undefined)
    rows.push(
      unmeasured('the excluded_tasks document is not read by this scan'),
    );
  else rows.push(na('no tasks block'));
  return outcome('pap-interfaces', pap, rows, evidence);
});

export const papEndpointEnforcement = papCheck(
  'pap-endpoint-enforcement',
  (bundle, pap) => {
    const { doc } = pap;
    const issuer = issuerOf(bundle, pap);
    const web = object(doc.web) ? doc.web : {};
    const rows: Row[] = [];
    const evidence: Observation[] = [];
    // Collector probes send only GET and OPTIONS: an endpoint that is judged
    // by what it answers to a POST is reported as not asked, never sent one.
    const notAsked: string[] = [];
    if (issuer.kind === 'found')
      notAsked.push(
        "the token endpoint's answer to a refresh token it never issued (a POST)",
      );
    const protocols =
      object(doc.agent) && Array.isArray(doc.agent.protocols)
        ? doc.agent.protocols.filter(object)
        : [];
    for (const p of protocols)
      if (p.type === 'poppy' && typeof p.endpoint === 'string')
        notAsked.push(
          `${p.endpoint}'s answer without a Poppy-Session header (a POST)`,
        );
    if (typeof web.browser_session_endpoint === 'string')
      notAsked.push(
        `${web.browser_session_endpoint} (its form and cookie are not loaded by this scan, and its code submission is a POST)`,
      );
    const operations =
      object(doc.extensions) && Array.isArray(doc.extensions.operations)
        ? doc.extensions.operations.filter(object)
        : [];
    for (const e of operations)
      if (e.version === '3' && typeof e.endpoint === 'string')
        notAsked.push(
          `${e.endpoint}'s answer without a Poppy-Session header (a POST)`,
        );
    // The MCP handshake the scan already makes: a server that needs a token
    // answers without one with 401 and a challenge naming resource_metadata.
    for (const url of apis(pap, 'mcp')) {
      const server = mcpServer(bundle, url);
      if (server) evidence.push(server);
      if (!server || server.response.status === null)
        rows.push(unmeasured(`${url} was not reached`));
      else if (!mcpAuthRequired(server)) rows.push(na(`${url} needs no token`));
      else
        rows.push(
          check(
            namedResourceMetadata(
              server.response.headers.find((h) => h.name === 'www-authenticate')
                ?.value,
            ) !== null,
            `${url} answers 401 with a challenge naming resource_metadata`,
            `${url} answers 401 without a challenge naming resource_metadata`,
          ),
        );
    }
    const has = (o: RowOutcome) => rows.some((r) => r.outcome === o);
    if (!has('pass') && !has('fail') && notAsked.length)
      return judged(
        'pap-endpoint-enforcement',
        COULDNT_CHECK,
        'pap.needs_post',
        [pap.file, ...evidence],
        {
          details: { not_asked: notAsked.join('; ') },
        },
      );
    for (const note of notAsked) rows.push(unmeasured(`not asked: ${note}`));
    if (!rows.length)
      rows.push(na('poppy.json names no endpoint that needs credentials'));
    return outcome('pap-endpoint-enforcement', pap, rows, evidence);
  },
);

/** The MCP servers the site's ARD catalog leads to, directly or by a server card. */
function ardServers(bundle: CaptureBundle): {
  servers: Set<string>;
  catalogs: Observation[];
} {
  const catalogs = bundle.observations.filter(
    (o) => metadata(o)?.operation === 'ard.manifest' && successful(o),
  );
  const ids = new Set(catalogs.map((o) => o.id));
  const cards = new Set(
    bundle.observations
      .filter(
        (o) =>
          metadata(o)?.operation === 'mcp.card' &&
          ids.has(metadata(o)?.sourceObservationId ?? ''),
      )
      .map((o) => o.id),
  );
  const servers = new Set(
    bundle.observations
      .filter((o) => {
        const m = metadata(o);
        return (
          m?.operation === 'mcp.runtime' &&
          (ids.has(m.sourceObservationId) || cards.has(m.sourceObservationId))
        );
      })
      .map((o) => o.requestedUrl),
  );
  return { servers, catalogs };
}

export const papCrossProtocol = papCheck(
  'pap-cross-protocol',
  (bundle, pap) => {
    const issuer = issuerOf(bundle, pap);
    const evidence: Observation[] = [...issuer.evidence];
    const rows: Row[] = [];
    const mcp = apis(pap, 'mcp').map((u) => publicLinkUrl(u) ?? u);
    const ard = ardServers(bundle);
    evidence.push(...ard.catalogs);
    if (!mcp.length) rows.push(na('poppy.json lists no MCP server'));
    else if (!ard.servers.size)
      rows.push(na('the ARD catalog leads to no MCP server'));
    else {
      const differ = [
        ...mcp.filter((u) => !ard.servers.has(u)),
        ...[...ard.servers].filter((u) => !mcp.includes(u)),
      ];
      rows.push(
        check(
          !differ.length,
          'poppy.json and the ARD catalog list the same MCP server(s)',
          `listed by only one of poppy.json and the ARD catalog: ${differ.join(', ')}`,
        ),
      );
    }
    if (!ard.catalogs.length) rows.push(na('no ARD catalog to compare'));
    else {
      const hosts = [
        ...new Set(ard.catalogs.map((o) => lower(new URL(o.finalUrl).host))),
      ];
      rows.push(
        check(
          pap.domain !== null && hosts.includes(pap.domain),
          `the ARD catalog is on ${String(pap.domain)}`,
          `the ARD catalog is on ${hosts.join(', ')}, not on ${String(pap.domain)}`,
        ),
      );
    }
    const authMd = bundle.observations.filter(
      (o) => metadata(o)?.operation === 'auth.instructions' && successful(o),
    );
    const authExamples = authMd.flatMap((o) => parseAuthMd(body(o)).examples);
    if (issuerInFile(pap.version)) {
      // Drafts 0.1 and 0.2: auth.issuer is the one the protected resource
      // metadata lists.
      const prm = pap.domain
        ? jsonOf(resourceMetadata(bundle, `https://${pap.domain}`))
        : null;
      const listed =
        prm && strings(prm.authorization_servers)
          ? prm.authorization_servers
          : [];
      rows.push(
        issuer.kind !== 'found' || !listed.length
          ? na(
              'no issuer in both poppy.json and the protected resource metadata',
            )
          : check(
              listed.includes(issuer.issuer),
              `auth.issuer ${issuer.issuer} is the one the protected resource metadata lists`,
              `auth.issuer ${issuer.issuer} is not among ${listed.join(', ')}`,
            ),
      );
    } else
      rows.push(
        na(
          'from Draft 0.3 the issuer comes from the protected resource metadata, which the discovery check reads',
        ),
      );
    const sharedIssuer =
      issuer.kind === 'found' &&
      authExamples.some(
        (e) => e.field === 'issuer' && e.value === issuer.issuer,
      );
    if (!sharedIssuer) rows.push(na('no other protocol shares the PAP issuer'));
    else {
      const as = jsonOf(issuerMetadata(bundle, issuer.issuer));
      const sent = [
        ...new Set([
          'refresh_token',
          ...authExamples
            .filter((e) => e.field === 'grant_type')
            .map((e) => e.value),
        ]),
      ];
      const grants =
        as && strings(as.grant_types_supported)
          ? as.grant_types_supported
          : null;
      rows.push(
        !grants
          ? unmeasured("the issuer's grant_types_supported was not read")
          : check(
              sent.every((g) => grants.includes(g)),
              'grant_types_supported names every grant PAP and auth.md send',
              `grant_types_supported lacks ${sent.filter((g) => !grants.includes(g)).join(', ')}`,
            ),
      );
    }
    const challenges = new Set(
      apis(pap, 'mcp').flatMap((url) => {
        const server = mcpServer(bundle, url);
        const named =
          server && mcpAuthRequired(server)
            ? namedResourceMetadata(
                server.response.headers.find(
                  (h) => h.name === 'www-authenticate',
                )?.value,
              )
            : null;
        return named ? [named] : [];
      }),
    );
    rows.push(
      challenges.size === 0
        ? na('no recorded 401 challenge from an MCP server poppy.json lists')
        : check(
            challenges.size === 1,
            'every 401 challenge names the same resource_metadata',
            `the 401 challenges name ${[...challenges].join(', ')}`,
          ),
    );
    // Each other domain the issuer lists publishes its own poppy.json, naming
    // the same issuer or none (up to three are read: the collector).
    if (issuer.kind === 'found') {
      const others = bundle.observations.filter(
        (o) =>
          metadata(o)?.operation === 'pap.discovery' &&
          metadata(o)?.expectedIdentifier === issuer.issuer,
      );
      evidence.push(...others);
      const covered: string[] = [];
      for (const other of others) {
        const host = new URL(other.requestedUrl).host;
        if (other.response.status === null || unavailable(other)) {
          rows.push(unmeasured(`${host}'s poppy.json was not read`));
          continue;
        }
        const theirs = jsonOf(other);
        const auth = theirs && object(theirs.auth) ? theirs.auth : {};
        if (!theirs)
          rows.push(
            fail(
              `${host} serves no poppy.json (HTTP ${String(other.response.status)})`,
            ),
          );
        else if (auth.issuer !== undefined && auth.issuer !== issuer.issuer)
          rows.push(
            fail(
              `${host}'s poppy.json names issuer ${JSON.stringify(auth.issuer)}`,
            ),
          );
        else covered.push(host);
      }
      if (covered.length)
        rows.push(
          pass(
            `${covered.join(', ')} publish a poppy.json naming no other issuer`,
          ),
        );
      if (!others.length)
        rows.push(na('the issuer lists no other domain the scan read'));
    } else rows.push(na('no issuer, so no other domain is bound to it'));
    // A mismatch is a warning, never a fail: no pinned spec makes these a MUST.
    return outcome('pap-cross-protocol', pap, rows, evidence, warning(1));
  },
);

export const papChecks: Partial<Record<CatalogId, Check>> = {
  'pap-discovery': papDiscovery,
  'pap-issuer-binding': papIssuerBinding,
  'pap-auth-config': papAuthConfig,
  'pap-interfaces': papInterfaces,
  'pap-endpoint-enforcement': papEndpointEnforcement,
  'pap-cross-protocol': papCrossProtocol,
};
