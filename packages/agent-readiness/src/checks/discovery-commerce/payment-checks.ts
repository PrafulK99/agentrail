import type {
  CaptureBundle,
  Observation,
  ReadinessDetails,
} from '@agentrail/readiness-contracts';

import { catalogById, type CatalogId } from '../../catalog.js';
import { EngineInvariantError } from '../../domain/engine-error.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import type { ReasonCode } from '../../remediation/details.js';
import { servers, tools } from '../agent-interfaces/mcp-checks.js';
import { document, metadata } from '../api-auth/metadata.js';
import { body, readJson, unavailable } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  NOT_APPLICABLE,
  PASSED,
  judged,
  warning,
  type Verdict,
} from '../outcomes.js';
import { ACP_PATHS, probe } from '../probes.js';
import { requestHeader, websiteOf } from '../site-reads.js';
import { fields, object } from './common.js';
import { inspectMpp, inspectMppDiscovery, paymentChallenges } from './mpp.js';
import { ucpCheckout, ucpWallets } from './ucp.js';
import { inspectX402 } from './x402.js';

/**
 * scoring version 3 grades each way to pay on depth and counts only
 * the best one ("depth-and-best-payment-path"): of ucp-support, acp-support,
 * mpp-support, x402-support and agent-wallet-checkout, the one earning the
 * most points keeps its result and the others are not applicable; when none
 * earns points, all five are not applicable, each keeping what it found in
 * its details. Each check here grades all five from the same evidence and
 * keeps its own result only when it is that best one, so a stored result
 * says not applicable itself; the score is not adjusted afterwards.
 */
type Way = 'ucp' | 'acp' | 'mpp' | 'x402' | 'agent wallet';

/** The scoring model's order of the five; on equal points the first one counts. */
const WAYS: readonly Way[] = ['ucp', 'acp', 'mpp', 'x402', 'agent wallet'];

const CHECK_OF: Readonly<Record<Way, CatalogId>> = {
  ucp: 'ucp-support',
  acp: 'acp-support',
  mpp: 'mpp-support',
  x402: 'x402-support',
  'agent wallet': 'agent-wallet-checkout',
};

/** A way to pay's points: its check's, from the catalogue. */
function points(way: Way): number {
  const entry = catalogById.get(CHECK_OF[way]);
  if (!entry)
    throw new EngineInvariantError(`the catalogue has no ${CHECK_OF[way]}`);
  return entry.points;
}

/** What one way to pay earned, and the result its check gives for it. */
interface Grade {
  readonly earned: number;
  readonly verdict: Verdict;
  readonly reasonCode: ReasonCode;
  readonly evidence: readonly Observation[];
  readonly details: ReadinessDetails;
  /** Where the finding is filed when there is no evidence to name it by. */
  readonly at?: { readonly resourceId: string; readonly surfaceIds: string[] };
}

/** The scoring model's check rescaling: a grade times the points, to two decimals. */
const pointsOf = (way: Way, share: number) =>
  Math.round(share * points(way) * 100) / 100;

function nothing(bundle: CaptureBundle): Grade {
  return {
    earned: 0,
    verdict: warning(0),
    reasonCode: 'payments.none',
    evidence: [],
    details: {},
    at: {
      resourceId: websiteOf(bundle).url,
      surfaceIds: [websiteOf(bundle).id],
    },
  };
}

/** A grade below full depth: a warning naming what is missing. */
function partial(
  way: Way,
  share: number,
  evidence: Observation,
  missing: readonly string[],
): Grade {
  const earned = pointsOf(way, share);
  return earned >= points(way)
    ? {
        earned,
        verdict: PASSED,
        reasonCode: 'payments.supported',
        evidence: [evidence],
        details: { url: evidence.finalUrl },
      }
    : {
        earned,
        verdict: warning(earned),
        reasonCode: 'payments.partial',
        evidence: [evidence],
        details: { url: evidence.finalUrl, missing: missing.join('; ') },
      };
}

/** Found, but worth no points: the details say what was found. */
function unearned(evidence: Observation, found: string): Grade {
  return {
    earned: 0,
    verdict: warning(0),
    reasonCode: 'payments.unearned',
    evidence: [evidence],
    details: { found },
  };
}

/**
 * MPP: a valid 402 challenge (`WWW-Authenticate: Payment`) earns 0.75 of the
 * points; one that names method="stripe" earns all of them. An
 * `x-payment-info` declaration in the site's OpenAPI document with no live
 * challenge earns 0.6.
 */
function mppGrade(bundle: CaptureBundle): Grade {
  const challenges = bundle.observations.filter((o) =>
    inspectMpp(o).every((a) => a.outcome === 'pass'),
  );
  const stripe = challenges.find((o) =>
    paymentChallenges(fields(o, 'www-authenticate').join(', ')).parameters.some(
      (p) => p.method === 'stripe',
    ),
  );
  if (stripe) return partial('mpp', 1, stripe, []);
  const [challenge] = challenges;
  if (challenge)
    return partial('mpp', 0.75, challenge, [
      'a challenge that names method="stripe"',
    ]);
  const declared = bundle.observations.find(
    (o) =>
      metadata(o)?.operation === 'api.description' &&
      inspectMppDiscovery(o).every((a) => a.outcome === 'pass'),
  );
  if (declared)
    return partial('mpp', 0.6, declared, [
      'a live 402 challenge for an x-payment-info operation',
    ]);
  return nothing(bundle);
}

/** x402: a validated live 402 challenge earns all the points. */
function x402Grade(bundle: CaptureBundle): Grade {
  const challenge = bundle.observations.find((o) =>
    inspectX402(o).every((a) => a.outcome === 'pass'),
  );
  return challenge ? partial('x402', 1, challenge, []) : nothing(bundle);
}

const DATED = /^\d{4}-\d{2}-\d{2}$/u;

/** A UCP profile the scan read, parsed; null for one it could not use. */
function ucpProfiles(bundle: CaptureBundle) {
  return bundle.observations.flatMap((o) => {
    if (metadata(o)?.operation !== 'commerce.ucp') return [];
    const d = document(o);
    return d.reason || !object(d.value) || !object(d.value.ucp)
      ? []
      : [{ o, value: d.value, ucp: d.value.ucp }];
  });
}

/** The MCP servers the scan connected to whose tools include a checkout tool. */
function checkoutToolServers(bundle: CaptureBundle): Set<string> {
  return new Set(
    servers(bundle)
      .filter(
        (s) =>
          s.connected &&
          tools(s).some(
            (t) => typeof t.name === 'string' && /checkout/iu.test(t.name),
          ),
      )
      .map((s) => s.o.requestedUrl),
  );
}

/**
 * UCP, on depth: a dated version (YYYY-MM-DD) is required and earns nothing
 * alone; then 3 x the sum of a checkout capability (0.35), a payment handler
 * (0.25), and checkout an agent can reach (0.4 for checkout tools listed by
 * the profile's MCP server, 0.2 for a declared REST service). The collector
 * does not connect to a UCP profile's MCP endpoint and call tools/list there
 * itself; the 0.4 is known only when the scan connected to that server
 * anyway (the site pointed it there). Otherwise an MCP-only checkout earns
 * nothing for reach and the details say why. The best profile counts.
 */
function ucpGrade(bundle: CaptureBundle): Grade {
  const listed = checkoutToolServers(bundle);
  let best: Grade | null = null;
  for (const profile of ucpProfiles(bundle)) {
    const grade = ucpProfileGrade(profile, listed);
    if (!best || grade.earned > best.earned) best = grade;
  }
  return best ?? nothing(bundle);
}

/** One UCP profile's grade; `listed` are the MCP servers with checkout tools. */
function ucpProfileGrade(
  { o, value, ucp }: ReturnType<typeof ucpProfiles>[number],
  listed: ReadonlySet<string>,
): Grade {
  if (typeof ucp.version !== 'string' || !DATED.test(ucp.version))
    return unearned(
      o,
      `a UCP profile at ${o.finalUrl} without a dated version`,
    );
  const checkout = ucpCheckout(value);
  const handlers = ucp.payment_handlers;
  const handler =
    object(handlers) &&
    Object.values(handlers).some(
      (list) => Array.isArray(list) && list.some(object),
    );
  const tooled = checkout.mcp.some((endpoint) => listed.has(endpoint));
  const reach = tooled ? 0.4 : checkout.rest.length ? 0.2 : 0;
  const share = (checkout.checkout ? 0.35 : 0) + (handler ? 0.25 : 0) + reach;
  if (share === 0)
    return unearned(
      o,
      `a UCP profile at ${o.finalUrl} with a dated version and nothing else`,
    );
  const unlisted = checkout.mcp.length
    ? `checkout tools on its MCP server (${checkout.mcp.join(', ')}), whose tools this scan does not list`
    : 'checkout tools on an MCP server the profile declares';
  return partial('ucp', share, o, [
    ...(checkout.checkout ? [] : ['the dev.ucp.shopping.checkout capability']),
    ...(handler ? [] : ['a payment handler']),
    ...(tooled ? [] : [unlisted]),
  ]);
}

/**
 * The error types ACP's checkout API defines (Agentic Commerce Protocol,
 * checkout spec, Error.type).
 */
const ACP_ERROR_TYPES = new Set([
  'invalid_request',
  'request_not_idempotent',
  'processing_error',
  'service_unavailable',
]);

/**
 * Whether an answer carries ACP evidence: an ACP error (an error type ACP
 * defines, with a code and a message), dated `supported_versions`, or a
 * dated `API-Version` header. A 404, a generic API error or a Bearer
 * challenge alone does not.
 */
function acpEvidence(o: Observation): boolean {
  if (o.response.status === 404) return false;
  if (fields(o, 'api-version').some((v) => DATED.test(v.trim()))) return true;
  if (o.response.text === null) return false;
  const value = readJson(body(o))?.value;
  if (!object(value)) return false;
  if (
    typeof value.type === 'string' &&
    ACP_ERROR_TYPES.has(value.type) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string'
  )
    return true;
  return (
    Array.isArray(value.supported_versions) &&
    value.supported_versions.some((v) => typeof v === 'string' && DATED.test(v))
  );
}

/**
 * ACP's CORS guard: Access-Control-Allow-Origin must be *, the request's
 * origin, or absent.
 */
function corsAllowed(o: Observation): boolean {
  const allowed = fields(o, 'access-control-allow-origin');
  if (!allowed.length) return true;
  const origin = requestHeader(o, 'origin');
  return allowed.every((v) => v.trim() === '*' || v.trim() === origin);
}

/**
 * ACP, on depth: /.well-known/acp.json with a dated `protocol.version`
 * (0.5), then a live checkout endpoint (0.5), x 3. Full endpoint credit
 * needs a POST that answers with ACP evidence; this scan never sends a POST,
 * so the endpoint earns at most 0.25, the credit for an endpoint whose
 * OPTIONS preflight alone carries the evidence, and acp-support here is at
 * most 2.25 of its 3 points. The preflight is sent to /checkout_sessions on
 * the site and its api. host; /agentic_commerce/delegate_payment and the
 * checkout under acp.json's api_base_url are not asked.
 */
function acpGrade(bundle: CaptureBundle): Grade {
  const manifests = bundle.observations.filter(
    (o) => metadata(o)?.operation === 'commerce.acp-discovery',
  );
  const dated = manifests.find((o) => {
    const d = document(o);
    return (
      !d.reason &&
      object(d.value) &&
      object(d.value.protocol) &&
      typeof d.value.protocol.version === 'string' &&
      DATED.test(d.value.protocol.version)
    );
  });
  const preflights = bundle.observations.filter(
    (o) =>
      probe(o) &&
      o.request.method === 'OPTIONS' &&
      new URL(o.requestedUrl).pathname === ACP_PATHS.checkout,
  );
  const live = preflights.find((o) => corsAllowed(o) && acpEvidence(o));
  const share = (dated ? 0.5 : 0) + (live ? 0.25 : 0);
  const shown = dated ?? live;
  if (shown)
    return partial('acp', share, shown, [
      ...(dated ? [] : ['/.well-known/acp.json with a dated protocol version']),
      'a checkout session answered to a POST, which this scan never sends',
    ]);
  // Neither read got an answer: whether ACP is there is not known.
  if (
    manifests.every((o) => unavailable(o) !== null) &&
    preflights.every((o) => o.response.status === null)
  )
    return {
      earned: 0,
      verdict: COULDNT_CHECK,
      reasonCode: 'payments.unread',
      evidence: [...manifests, ...preflights],
      details: {},
      at: {
        resourceId: new URL('/.well-known/acp.json', websiteOf(bundle).url)
          .href,
        surfaceIds: [websiteOf(bundle).id],
      },
    };
  return nothing(bundle);
}

/**
 * Agent wallet: a UCP profile that declares a checkout capability and a
 * wallet an agent pays with, on a checkout an agent reaches (a REST service,
 * or checkout tools on the profile's MCP server) earns all the points; a
 * wallet on a checkout no agent reaches earns nothing. A checkout served
 * only over an MCP server whose tools the scan did not list cannot be told
 * (the collector never calls tools/list there).
 */
function walletGrade(bundle: CaptureBundle): Grade {
  const listed = checkoutToolServers(bundle);
  let unread: Grade | null = null;
  let unreached: Grade | null = null;
  for (const { o, value } of ucpProfiles(bundle)) {
    const wallets = ucpWallets(value);
    if (!wallets.length) continue;
    const checkout = ucpCheckout(value);
    const endpoint = checkout.checkout
      ? (checkout.rest[0] ?? checkout.mcp.find((e) => listed.has(e)))
      : undefined;
    if (endpoint)
      return {
        earned: points('agent wallet'),
        verdict: PASSED,
        reasonCode: 'wallet.reachable',
        evidence: [o],
        details: { wallets: wallets.join(', '), url: endpoint },
      };
    const mcp = checkout.checkout ? checkout.mcp[0] : undefined;
    if (mcp)
      unread ??= {
        earned: 0,
        verdict: COULDNT_CHECK,
        reasonCode: 'wallet.mcp_unread',
        evidence: [o],
        details: { wallets: wallets.join(', '), url: mcp },
      };
    else
      unreached ??= {
        earned: 0,
        verdict: warning(0),
        reasonCode: 'wallet.unreachable',
        evidence: [o],
        details: { wallets: wallets.join(', ') },
      };
  }
  return unread ?? unreached ?? nothing(bundle);
}

const GRADERS: Readonly<Record<Way, (bundle: CaptureBundle) => Grade>> = {
  ucp: ucpGrade,
  acp: acpGrade,
  mpp: mppGrade,
  x402: x402Grade,
  'agent wallet': walletGrade,
};

function outcome(id: CatalogId, grade: Grade, verdict: Verdict): CheckOutcome {
  return judged(id, verdict, grade.reasonCode, grade.evidence, {
    details: grade.details,
    ...grade.at,
  });
}

function paymentCheck(way: Way): Check {
  const id = CHECK_OF[way];
  return ({ bundle }) => {
    const grades = WAYS.map((w) => ({ way: w, grade: GRADERS[w](bundle) }));
    const best = grades.reduce((top, next) =>
      next.grade.earned > top.grade.earned ? next : top,
    );
    if (best.grade.earned > 0) {
      if (best.way === way) return outcome(id, best.grade, best.grade.verdict);
      return judged(
        id,
        NOT_APPLICABLE,
        'payments.other_protocol',
        best.grade.evidence,
        { details: { protocol: best.way } },
      );
    }
    const own = grades.find((g) => g.way === way)?.grade ?? nothing(bundle);
    // None earns: every payment check is not applicable, keeping what it
    // found; one that could not tell stays couldn't-check (left out of the
    // score, `UNCOUNTED_REASONS`), so a read that failed is not hidden.
    return outcome(
      id,
      own,
      own.verdict.status === 'couldnt_check' ? COULDNT_CHECK : NOT_APPLICABLE,
    );
  };
}

export const mppSupport = paymentCheck('mpp');
export const x402Support = paymentCheck('x402');
export const ucpSupport = paymentCheck('ucp');
export const acpSupport = paymentCheck('acp');
export const agentWalletCheckout = paymentCheck('agent wallet');
