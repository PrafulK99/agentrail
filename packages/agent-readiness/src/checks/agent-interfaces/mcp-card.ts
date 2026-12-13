import type {
  Observation,
  CaptureBundle,
  Assertion,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import type { ReasonCode } from '../../remediation/details.js';
import { unreadMetadata } from '../api-auth/api-description-checks.js';
import { document, object, result, metadata } from '../api-auth/metadata.js';
import { successful } from '../foundations/http.js';
import { FAILED, PASSED, judged, warning } from '../outcomes.js';
import { leastOf, servers, tools } from './mcp-checks.js';
import { cardValidator } from './schema.js';
export function inspectMcpCard(o: Observation, b: CaptureBundle): Assertion[] {
  const d = document(o);
  let reason = d.reason;
  if (!reason) {
    if (!object(d.value)) reason = 'mcp.invalid_card';
    else if (
      typeof d.value.$schema === 'string' &&
      !/^https:\/\/static\.modelcontextprotocol\.io\/schemas\/v1\/server-card\.schema\.json$/.test(
        d.value.$schema,
      )
    )
      reason = 'mcp.unsupported_card_version';
    else if (!cardValidator(d.value)) reason = 'mcp.invalid_card';
  }
  let consistency = reason;
  if (!consistency && object(d.value) && Array.isArray(d.value.remotes)) {
    if (
      d.value.remotes.some(
        (r) =>
          !object(r) ||
          r.type !== 'streamable-http' ||
          typeof r.url !== 'string' ||
          /[{}]/.test(r.url) ||
          r.headers !== undefined ||
          r.variables !== undefined,
      )
    )
      consistency = 'mcp.unsupported_remote_profile';
  }
  if (!consistency && object(d.value) && Array.isArray(d.value.remotes))
    for (const remote of d.value.remotes) {
      if (!object(remote) || typeof remote.url !== 'string') continue;
      const runtime = b.observations.find(
        (r) =>
          r.requestedUrl === remote.url &&
          metadata(r)?.operation === 'mcp.runtime',
      );
      if (!runtime) continue;
      if (
        !object(runtime.payload) ||
        !object(runtime.payload.mcp) ||
        runtime.payload.mcp.complete !== true
      ) {
        consistency ??= 'mcp.runtime_unverified';
        continue;
      }
      const results = runtime.payload.mcp.results;
      if (!Array.isArray(results)) {
        consistency ??= 'mcp.runtime_unverified';
        continue;
      }
      const discovery: unknown = results.find(
        (r) =>
          object(r) &&
          ['initialize', 'server/discover'].includes(String(r.method)),
      );
      const value =
        object(discovery) && object(discovery.result) ? discovery.result : null;
      const identity = value
        ? object(value.serverInfo)
          ? value.serverInfo
          : object(value._meta) &&
              object(value._meta['io.modelcontextprotocol/serverInfo'])
            ? value._meta['io.modelcontextprotocol/serverInfo']
            : null
        : null;
      if (
        identity &&
        (identity.name !== d.value.name || identity.version !== d.value.version)
      )
        consistency = 'mcp.card_runtime_mismatch';
      if (
        Array.isArray(remote.supportedProtocolVersions) &&
        !remote.supportedProtocolVersions.includes(runtime.payload.mcp.version)
      )
        consistency = 'mcp.card_version_mismatch';
    }
  return [
    ...(metadata(o)?.discoveryHint
      ? [result('discovery-hint', 'metadata.absent', o)].map((a) => ({
          ...a,
          reasonCode: 'mcp.legacy_compatibility_hint',
        }))
      : []),
    result('metadata-shape', reason, o),
    result('metadata-consistency', consistency, o),
  ];
}

const CARD_SCHEMA =
  'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';
/** The extension schema's reverse-DNS name (namespace/server), from mcp-card.json. */
const REVERSE_DNS_NAME = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u;
const ROOT_CARD = /^\/\.well-known\/mcp\/server-card(?:\.json)?$/u;

type Json = Record<string, unknown>;

/** An address as compared: parsed and serialized, so trivial spellings agree. */
function sameAddress(a: unknown, b: string): boolean {
  return (
    typeof a === 'string' &&
    URL.canParse(a) &&
    URL.canParse(b) &&
    new URL(a).href === new URL(b).href
  );
}

/** The server addresses a card names: remotes[].url and serverUrl. */
function cardAddresses(card: Json): string[] {
  const remotes = Array.isArray(card.remotes) ? card.remotes : [];
  return [
    ...remotes.flatMap((r) =>
      object(r) && typeof r.url === 'string' ? [r.url] : [],
    ),
    ...(typeof card.serverUrl === 'string' ? [card.serverUrl] : []),
  ];
}

/** `<server URL>/server-card`: the card served at the server's own address. */
function servedAt(server: string, card: Observation): boolean {
  if (!URL.canParse(server)) return false;
  const at = new URL(server);
  at.pathname = at.pathname.replace(/\/$/u, '') + '/server-card';
  return sameAddress(card.requestedUrl, at.href);
}

/** A metadata file that answered as a JSON object: the object, or null. */
function cardValue(o: Observation): Json | null {
  const d = document(o);
  return !d.reason && object(d.value) ? d.value : null;
}

const hasText = (v: unknown) => typeof v === 'string' && v.trim() !== '';

interface Graded {
  readonly earned: number;
  readonly reason: ReasonCode;
  readonly details: Record<string, string | number>;
}

/** One card graded for one server, as the method grades it. */
function gradeCard(
  card: Json,
  file: Observation,
  server: string | null,
  live: readonly string[] | null,
): Graded {
  const addressed =
    server === null
      ? cardAddresses(card).length > 0
      : cardAddresses(card).some((a) => sameAddress(a, server)) ||
        servedAt(server, file);
  let missing: string[];
  let toolsMissing = false;
  if (card.$schema === CARD_SCHEMA) {
    // Graded by the extension schema: its required fields, and an address
    // for full credit; tools are left off as the extension says. A
    // description over the schema's 100 characters costs nothing.
    missing = [
      typeof card.name === 'string' && REVERSE_DNS_NAME.test(card.name)
        ? null
        : 'a reverse-DNS name',
      hasText(card.description) ? null : 'description',
      hasText(card.version) ? null : 'version',
      addressed ? null : 'a server address',
    ].filter((m): m is string => m !== null);
  } else {
    missing = [
      hasText(card.name) ? null : 'name',
      hasText(card.description) ? null : 'description',
      hasText(card.version) ? null : 'version',
      addressed ? null : 'a server address',
    ].filter((m): m is string => m !== null);
    toolsMissing = !Array.isArray(card.tools);
  }
  // The card's tool list against the live server's: listing a tool the
  // server lacks costs a point; leaving live tools out costs nothing.
  const listed = Array.isArray(card.tools)
    ? card.tools.flatMap((t) =>
        object(t) && typeof t.name === 'string' ? [t.name] : [],
      )
    : [];
  const extra = live ? listed.filter((n) => !live.includes(n)) : [];
  const url = file.requestedUrl;
  // Missing fields or tools[] leave 1 of 2 (sentry.io's card without a
  // version, cloudflare.com's without tools[], 2026-11).
  let earned = missing.length || toolsMissing ? 1 : 2;
  if (extra.length) earned = Math.max(0, earned - 1);
  const details = {
    url,
    missing: [...missing, ...(toolsMissing ? ['tools[]'] : [])].join(', '),
    extra: extra.join(', '),
  };
  const reason: ReasonCode = extra.length
    ? 'card.extra_tools'
    : missing.length
      ? 'card.missing_fields'
      : toolsMissing
        ? 'card.no_tools'
        : 'card.complete';
  return { earned, reason, details };
}

/** The cards the scan read, in the method's order of looking. */
function readCards(bundle: CaptureBundle): { file: Observation; card: Json }[] {
  const cards = bundle.observations.flatMap((o) => {
    if (metadata(o)?.operation !== 'mcp.card' || !successful(o)) return [];
    const card = cardValue(o);
    return card ? [{ file: o, card }] : [];
  });
  // /.well-known/mcp/server-card.json first, <server URL>/server-card last;
  // catalog entries and mcp.json's servers[].card between.
  const rank = (o: Observation) =>
    ROOT_CARD.test(new URL(o.requestedUrl).pathname)
      ? 0
      : o.requestedUrl.endsWith('/server-card')
        ? 2
        : 1;
  return cards.sort((a, b) => rank(a.file) - rank(b.file));
}

export const mcpServerCard: Check = ({ bundle }) => {
  const id = 'mcp-server-card';
  const all = servers(bundle);
  const cards = readCards(bundle);
  const oneServer = all.length <= 1;
  if (!all.length) {
    // No server found: a card with no address, or one naming any server,
    // is graded for the site.
    const first = cards[0];
    if (!first)
      return (
        unreadMetadata(
          bundle,
          id,
          'mcp.card',
          '/.well-known/mcp/server-card.json',
        ) ??
        judged(
          id,
          FAILED,
          'card.none',
          bundle.observations.filter(
            (o) => metadata(o)?.operation === 'mcp.card',
          ),
        )
      );
    const g = gradeCard(first.card, first.file, null, null);
    return outcome(id, g, [first.file]);
  }
  const outcomes: CheckOutcome[] = all.map((s) => {
    const url = s.o.requestedUrl;
    const host = URL.canParse(url) ? new URL(url).host : '';
    const onHost = all.filter(
      (o) =>
        URL.canParse(o.o.requestedUrl) &&
        new URL(o.o.requestedUrl).host === host,
    ).length;
    // A card counts for a server when one of its addresses is that server;
    // a root card also for the only server on its own host; a card with no
    // address only on a site with one server.
    const match = cards.find(({ file, card }) => {
      const addresses = cardAddresses(card);
      if (addresses.some((a) => sameAddress(a, url)) || servedAt(url, file))
        return true;
      const fileUrl = new URL(file.requestedUrl);
      if (
        ROOT_CARD.test(fileUrl.pathname) &&
        fileUrl.host === host &&
        onHost === 1
      )
        return true;
      return !addresses.length && oneServer;
    });
    if (!match)
      return judged(id, FAILED, 'card.none_for_server', [s.o], {
        details: { url },
      });
    const live =
      s.connected && s.o.state === 'complete'
        ? tools(s).flatMap((t) => (typeof t.name === 'string' ? [t.name] : []))
        : null;
    return outcome(id, gradeCard(match.card, match.file, url, live), [
      match.file,
      s.o,
    ]);
  });
  return leastOf(outcomes);
};

function outcome(
  id: CatalogId,
  g: Graded,
  evidence: Observation[],
): CheckOutcome {
  return judged(
    id,
    g.earned >= 2 ? PASSED : g.earned > 0 ? warning(g.earned) : FAILED,
    g.reason,
    evidence,
    { details: g.details },
  );
}

/**
 * mcp-server-card graded per server (it lives in discovery-file-checks.ts
 * today): the lead registers this and removes that one.
 */
export const mcpCardChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-server-card': mcpServerCard,
};
