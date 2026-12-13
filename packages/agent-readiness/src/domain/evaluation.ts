import {
  agentReadinessCaptureBundleSchema,
  agentReadinessFindingSchema,
  readinessResultSchema,
  type Assertion,
  type CaptureBundle,
  type Finding,
  type ReadinessCheckResult,
  type ReadinessLookups,
  type ReadinessResult,
  type ReadinessScanKind,
  type ReadinessCheckAnswers,
  type ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';

import { checkCatalog, type CatalogEntry, type CatalogId } from '../catalog.js';
import { checks } from '../checks/registry.js';
import { mediaType, pageFor, successful } from '../checks/foundations/http.js';
import { families } from '../families.js';
import { applicability } from './applicability.js';
import type { CheckDefinition } from './check.js';
import { canonicalHttpUrl } from './identity.js';
import {
  guardOutcome,
  type CheckOutcome,
  type EngineInput,
} from './outcome.js';
import { duringEvaluation } from './parse-once.js';
import { buildResources } from './resources.js';
import { METHOD, earnedPoints, scoreOutcomes } from './score.js';
import { mcpAnswered, mcpAppServed, mcpAuthRequired } from './site-evidence.js';
import { EngineInvariantError } from './engine-error.js';

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareOrdinal);
}

function normalizeFinding(finding: Finding): Finding {
  return {
    ...finding,
    surfaceIds: sortedUnique(finding.surfaceIds),
    evidenceIds: sortedUnique(finding.evidenceIds),
    assertions: [...finding.assertions]
      .map((assertion) => ({
        ...assertion,
        evidenceIds: sortedUnique(assertion.evidenceIds),
      }))
      .sort((left, right) => compareOrdinal(left.id, right.id)),
  };
}

function compareFindings(left: Finding, right: Finding): number {
  return (
    compareOrdinal(left.checkId, right.checkId) ||
    compareOrdinal(left.resourceId, right.resourceId) ||
    compareOrdinal(left.assertions[0]?.id ?? '', right.assertions[0]?.id ?? '')
  );
}

function assertionIdentity(finding: Finding, assertion: Assertion): string {
  return `${finding.checkId}\u0000${finding.resourceId}\u0000${assertion.id}`;
}

/**
 * A finding as stored: schema-checked, its lists sorted, stamped with the
 * version of the check that made it, and naming only evidence that exists.
 */
function verified(
  input: CaptureBundle,
  raw: Finding,
  check: { readonly id: string; readonly version: string },
  parts: readonly string[] | null,
  seen: Set<string>,
): Finding {
  const evidenceIds = new Set(input.observations.map((item) => item.id));
  const finding = normalizeFinding({
    ...agentReadinessFindingSchema.parse(raw),
    checkVersion: check.version,
  });
  if (finding.checkId !== check.id)
    throw new EngineInvariantError(
      `check ${check.id} produced a ${finding.checkId}`,
    );
  for (const evidenceId of [
    ...finding.evidenceIds,
    ...finding.assertions.flatMap((assertion) => assertion.evidenceIds),
  ])
    if (!evidenceIds.has(evidenceId))
      throw new EngineInvariantError(`unknown evidence ID: ${evidenceId}`);
  for (const assertion of finding.assertions) {
    if (parts && !parts.includes(assertion.id))
      throw new EngineInvariantError(`${check.id} has no part ${assertion.id}`);
    const identity = assertionIdentity(finding, assertion);
    if (seen.has(identity))
      throw new EngineInvariantError(
        `duplicate assertion identity: ${identity}`,
      );
    seen.add(identity);
  }
  return finding;
}

function evaluateFamilies(
  input: CaptureBundle,
  lookups: ReadinessLookups,
  selected: readonly CheckDefinition[],
): readonly Finding[] {
  const seen = new Set<string>();
  return selected
    .flatMap((family) =>
      family
        .evaluate(input, lookups)
        .map((raw) => verified(input, raw, family, family.parts, seen)),
    )
    .sort(compareFindings);
}

/** One earlier family's findings, for that family's tests and tools. */
export function evaluateFamily(
  family: string,
  rawInput: CaptureBundle,
  lookups: ReadinessLookups,
): readonly Finding[] {
  return duringEvaluation(() =>
    evaluateFamilies(
      agentReadinessCaptureBundleSchema.parse(rawInput),
      lookups,
      families.filter((check) => check.family === family),
    ),
  );
}

/**
 * What the scanned address is: an address whose MCP handshake answered is an
 * MCP server (an MCP App when it lists MCP App interfaces), unless the same
 * address also serves a web page, when the website wins.
 */
function scanKindOf(bundle: CaptureBundle): {
  kind: ReadinessScanKind;
  signInRequired: boolean;
} {
  const website =
    bundle.surfaces.find((s) => s.kind === 'website') ?? bundle.surfaces[0];
  if (!website)
    throw new EngineInvariantError('a scan has at least one address');
  const address = canonicalHttpUrl(website.url);
  const handshakes = bundle.observations.filter(
    (o) => mcpAnswered(o) && canonicalHttpUrl(o.requestedUrl) === address,
  );
  const page = pageFor(
    {
      ...bundle,
      observations: bundle.observations.filter((o) => o.kind !== 'browser'),
    },
    website.url,
  );
  if (
    !handshakes.length ||
    (page && successful(page) && mediaType(page) === 'text/html')
  )
    return { kind: 'website', signInRequired: false };
  return {
    kind: handshakes.some(mcpAppServed) ? 'mcp-app' : 'mcp-server',
    signInRequired: handshakes.every(mcpAuthRequired),
  };
}

function outcomeOf(entry: CatalogEntry, input: EngineInput): CheckOutcome {
  const applies = applicability(entry, input.kind, input.siteFacts);
  if (applies.kind === 'not_applicable')
    return {
      status: 'not_applicable',
      earned: 0,
      reasonCode: applies.reasonCode,
      details: {},
      findings: [],
    };
  if (applies.kind === 'couldnt_check')
    return {
      status: 'couldnt_check',
      earned: 0,
      reasonCode: applies.reasonCode,
      details: applies.details,
      findings: [],
    };
  const check = checks[entry.id as CatalogId];
  if (!check)
    return {
      status: 'couldnt_check',
      earned: 0,
      reasonCode: 'method.no_check',
      details: {},
      findings: [],
    };
  const outcome = check(input);
  const earned = earnedPoints(outcome.earned);
  return guardOutcome(entry, {
    ...outcome,
    // A part grade that rounds up to all the points stays a hundredth short:
    // a warning never reads as a pass.
    earned:
      outcome.status === 'warning' && entry.points > 0
        ? Math.min(earned, entry.points - 0.01)
        : earned,
  });
}

/**
 * A scan scored: what the address is, whether each check applies, each
 * check's outcome (refusing an impossible one), the layers and the score,
 * the earlier families' findings, and the scan's pages. Pure: it reads only
 * the evidence and the site facts and lookups recorded beside it.
 */
export function scoreScan(rawInput: {
  readonly bundle: CaptureBundle;
  readonly siteFacts: ReadinessSiteFacts;
  /** `check-answers.json`; null for a scan scored without it. */
  readonly checkAnswers: ReadinessCheckAnswers | null;
  readonly lookups: ReadinessLookups;
}): ReadinessResult {
  return duringEvaluation(() => {
    const bundle = agentReadinessCaptureBundleSchema.parse(rawInput.bundle);
    const { kind, signInRequired } = scanKindOf(bundle);
    const familyFindings = evaluateFamilies(bundle, rawInput.lookups, families);
    if (signInRequired)
      return readinessResultSchema.parse({
        method: METHOD,
        scanKind: kind,
        unscored: 'sign_in_required',
        score: null,
        layers: [],
        checks: [],
        findings: familyFindings,
        resources: buildResources(bundle, familyFindings),
      });

    const input: EngineInput = {
      bundle,
      kind,
      siteFacts: rawInput.siteFacts,
      checkAnswers: rawInput.checkAnswers,
      lookups: rawInput.lookups,
    };
    const seen = new Set<string>();
    const findings: Finding[] = [];
    const outcomes = checkCatalog.map((entry) => {
      const outcome = outcomeOf(entry, input);
      const positions = outcome.findings.map((raw) => {
        findings.push(verified(bundle, raw, entry, null, seen));
        return findings.length - 1;
      });
      return { entry, outcome, positions };
    });
    findings.push(...familyFindings);

    const scoring = scoreOutcomes(
      outcomes.map(({ entry, outcome }) => ({
        entry,
        status: outcome.status,
        earned: outcome.earned,
        reasonCode: outcome.reasonCode,
      })),
    );
    const checkResults: ReadinessCheckResult[] = outcomes.map(
      ({ entry, outcome, positions }) => ({
        id: entry.id,
        version: entry.version,
        status: outcome.status,
        earned: outcome.earned,
        points: entry.points,
        reasonCode: outcome.reasonCode,
        details: outcome.details,
        fixGain: scoring.fixGains.get(entry.id) ?? null,
        findings: positions,
      }),
    );
    return readinessResultSchema.parse({
      method: METHOD,
      scanKind: kind,
      unscored: null,
      score: scoring.score,
      layers: scoring.layers,
      checks: checkResults,
      findings,
      resources: buildResources(bundle, findings),
    });
  });
}
