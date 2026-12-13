import type {
  ReadinessDetails,
  ReadinessScanKind,
  ReadinessSiteFact,
  ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';

import type { CatalogEntry } from '../catalog.js';
import type { ReasonCode } from '../remediation/details.js';
import { EngineInvariantError } from './engine-error.js';

/** The reason a check does not apply, by the unmet need. */
const UNMET: Readonly<Record<string, ReasonCode>> = {
  api: 'applicability.no_api',
  'rest-api': 'applicability.no_rest_api',
  'graphql-api': 'applicability.no_graphql_api',
  openapi: 'applicability.no_openapi',
  'developer-audience': 'applicability.no_developer_audience',
  'paid-product': 'applicability.no_paid_product',
  'mcp-server': 'applicability.no_mcp_server',
  'mcp-app': 'applicability.no_mcp_app',
  'api|mcp-server': 'applicability.no_api_or_mcp_server',
};

function unmet(need: Need): ReasonCode {
  const key = typeof need === 'string' ? need : need.join('|');
  const reason = UNMET[key];
  if (!reason)
    throw new EngineInvariantError(`no reason for the unmet need ${key}`);
  return reason;
}

export type Applicability =
  | { readonly kind: 'applies' }
  | { readonly kind: 'not_applicable'; readonly reasonCode: ReasonCode }
  | {
      readonly kind: 'couldnt_check';
      readonly reasonCode: ReasonCode;
      readonly details: ReadinessDetails;
    };

type Need = ReadinessSiteFact | readonly ReadinessSiteFact[];

/** A need holds, does not, or rests on a fact nobody could decide. */
function judge(
  need: Need,
  facts: ReadinessSiteFacts['facts'],
): true | false | { fact: ReadinessSiteFact; cause: string } {
  const alternatives = typeof need === 'string' ? [need] : need;
  let undecided: { fact: ReadinessSiteFact; cause: string } | null = null;
  for (const fact of alternatives) {
    const answer = facts[fact];
    // Agents could not get into the homepage: the check runs, and one that
    // needs the page fails with that cause (agents can't get in).
    if (answer.status === 'undecided' && answer.agentsRefused) return true;
    if (answer.status === 'undecided')
      undecided ??= { fact, cause: answer.cause };
    else if (answer.answer) return true;
  }
  return undecided ?? false;
}

/**
 * Whether a check applies to this scan: the catalogue says which kinds of
 * scan it runs on and which site facts it needs. A fact that does not hold
 * makes it not applicable, with that fact's reason; a fact nobody could
 * decide makes it couldn't-check, with the fact's cause. Pure.
 */
export function applicability(
  entry: CatalogEntry,
  kind: ReadinessScanKind,
  siteFacts: ReadinessSiteFacts,
): Applicability {
  // Every check that does not run on all kinds runs on websites only.
  if (!entry.runsOn.includes(kind))
    return {
      kind: 'not_applicable',
      reasonCode: 'applicability.runs_on_website',
    };
  let undecided: { fact: ReadinessSiteFact; cause: string } | null = null;
  for (const need of entry.needs) {
    const held = judge(need, siteFacts.facts);
    if (held === false)
      return {
        kind: 'not_applicable',
        reasonCode: unmet(need),
      };
    if (held !== true) undecided ??= held;
  }
  return undecided
    ? {
        kind: 'couldnt_check',
        reasonCode: 'applicability.fact_undecided',
        details: { fact: undecided.fact, cause: undecided.cause },
      }
    : { kind: 'applies' };
}
