import { canonicalHttpUrl } from '../../domain/identity.js';
import {
  agentReadinessBrowserPayloadSchema,
  type CaptureBundle,
  type Assertion,
  type Finding,
  type Observation,
} from '@agentrail/readiness-contracts';
import { assertion, entryRefusal, finding, pageFor } from './http.js';
// A sufficient browser alternative can establish one named assertion; its
// provenance never claims the other representations passed.
export function withRenderedAlternatives(
  evaluate: (bundle: CaptureBundle) => Finding[],
): (bundle: CaptureBundle) => Finding[] {
  return (bundle) => {
    // Browser observations are not raw HTML; the raw evaluator never sees them.
    const raw: CaptureBundle = {
      ...bundle,
      observations: bundle.observations.filter((o) => o.kind !== 'browser'),
    };
    return evaluate(raw).map((base) => {
      // Agents can't get in: a browser view of the same page cannot rescue it.
      const entry = pageFor(raw, base.resourceId);
      if (entry && entryRefusal(entry)) return base;
      const browsers = bundle.observations.filter(
        (o) =>
          o.kind === 'browser' &&
          canonicalHttpUrl(o.requestedUrl) ===
            canonicalHttpUrl(base.resourceId) &&
          o.surfaceIds.some((id) => base.surfaceIds.includes(id)),
      );
      if (!browsers.length) return base;
      return finding(
        base.checkId,
        base.resourceId,
        base.surfaceIds,
        base.assertions.map((a) => combine(a, browsers)),
      );
    });
  };
}
function combine(raw: Assertion, observations: Observation[]): Assertion {
  const alternatives: Assertion[] = [raw];
  for (const o of observations) {
    const parsed = agentReadinessBrowserPayloadSchema.safeParse(o.payload);
    if (!parsed.success || !parsed.data.variants.length) {
      alternatives.push(
        assertion(raw.id, 'unverified', 'browser.unsupported_payload', [o]),
      );
      continue;
    }
    const seen = new Set<string>();
    for (const v of parsed.data.variants) {
      const eligible =
        (o.state === 'complete' || o.state === 'truncated') &&
        v.documentUrl === o.finalUrl &&
        !!v.bodySha256 &&
        !!v.policySha256 &&
        v.status !== null &&
        v.status >= 200 &&
        v.status < 300 &&
        v.structure.complete &&
        !seen.has(v.mode);
      seen.add(v.mode);
      let outcome: Assertion['outcome'] = 'unverified';
      if (eligible) {
        outcome =
          raw.id === 'main-text'
            ? v.structure.text.trim()
              ? 'pass'
              : 'fail'
            : raw.id === 'headings'
              ? v.structure.headings.some((x) => x.trim())
                ? 'pass'
                : 'fail'
              : raw.id === 'landmarks'
                ? v.structure.landmarks
                  ? 'pass'
                  : 'fail'
                : !v.structure.controls.length
                  ? 'not_applicable'
                  : v.structure.controls.every((x) => x.trim())
                    ? 'pass'
                    : 'fail';
        // Runtime issues cannot erase observed presence. Absence and the claim
        // that every control has a name still require complete variant coverage.
        // An incomplete later variant does not invalidate this captured variant.
        if (
          v.reasonCodes.length > 0 &&
          (raw.id === 'control-names' || outcome !== 'pass')
        )
          outcome = 'unverified';
      }
      alternatives.push(
        assertion(raw.id, outcome, 'browser.' + v.mode + '.' + raw.id, [o]),
      );
    }
  }
  const selected =
    alternatives.find((a) => a.outcome === 'pass') ??
    alternatives.find((a) => a.outcome === 'unverified') ??
    alternatives.find((a) => a.outcome === 'fail') ??
    raw;
  // Evidence points to all observed alternatives; reason identifies the proving one.
  // Full per-representation facts remain immutable in the referenced captures.
  return {
    ...selected,
    evidenceIds: [...new Set(alternatives.flatMap((a) => a.evidenceIds))],
  };
}
