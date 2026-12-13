import {
  METHOD,
  detailSentence,
  mcpAuthChecks,
  mcpChecks,
  failedLookups,
  type CatalogId,
  type Check,
  type CheckOutcome,
} from '@agentrail/agent-readiness';
import {
  READINESS_SITE_FACTS,
  readinessSiteFactsSchema,
  type CaptureBundle,
  type ConnectorCheckRuleResult,
  type ConnectorCheckState,
  type ReadinessSiteFacts,
} from '@agentrail/contracts';

import { sessionBundle, signInBundle } from './bundles.js';
import {
  clientRegistration,
  domainVerification,
  publicPages,
  toolCatchAll,
  toolDescriptionsMatch,
  toolHints,
  toolNameLength,
  toolNamesUnique,
  toolTitles,
  type Verdict,
} from './checks.js';
import type { ConnectorInspectionInput } from './inspection.js';
import { CONNECTOR_RULES, type ConnectorRuleId } from './rules.js';

/**
 * Scores what a submission check read against one directory's rules: the
 * readiness checks over the evidence rebuilt from the report, then the
 * connector rules the readiness checks have no counterpart for. Pure: the API
 * calls it when a runner reports.
 */

const NOT_ASKED = 'not asked for a submission check';

/** The MCP checks read only the evidence; nothing about a site is asked. */
const NO_SITE_FACTS: ReadinessSiteFacts = readinessSiteFactsSchema.parse({
  version: 1,
  facts: Object.fromEntries(
    READINESS_SITE_FACTS.map((fact) => [
      fact,
      { status: 'undecided', cause: NOT_ASKED, agentsRefused: false },
    ]),
  ),
});

/** The readiness checks over the signed-in session. */
type SessionCheck =
  | 'mcp-server'
  | 'mcp-transport-modern'
  | 'mcp-server-identity'
  | 'mcp-tool-naming'
  | 'mcp-resource-listing';

/** The readiness checks over the sign-in evidence. */
type SignInCheck =
  'mcp-auth-mechanism' | 'mcp-oauth-metadata' | 'mcp-pkce-s256';

/** Why a session's tools were not read, for every rule that reads them. */
const UNREAD_SESSION: Readonly<
  Record<ConnectorInspectionInput['report']['outcome'], string>
> = {
  inspected:
    'The server asks for sign-in and no test account is saved, so its tools were not read.',
  second_factor:
    'Signing in asked for a second factor, so the tools were not read.',
  consent_not_found:
    'Signing in stopped at a page with no button to approve, so the tools were not read.',
  registration_refused:
    'The authorization server would not register a client, so the tools were not read.',
  sign_in_failed:
    'The test account could not sign in, so the tools were not read.',
  server_unreachable:
    'The MCP server could not be reached, so the tools were not read.',
  server_invalid:
    'The MCP server answered, but not as an MCP server, so the tools were not read.',
  private_address:
    'An address the check was sent to is private or internal, so the check stopped there.',
  time_limit: 'The check ran out of time before the tools were read.',
  runner_failed:
    'The check could not finish on our side, so the tools were not read.',
};

const STATE_OF: Readonly<
  Record<CheckOutcome['status'], ConnectorCheckState | null>
> = {
  passed: 'passed',
  failed: 'failed',
  warning: 'warning',
  couldnt_check: 'couldnt_check',
  not_applicable: null,
};

function readiness(
  checks: Partial<Record<CatalogId, Check>>,
  id: CatalogId,
  bundle: CaptureBundle,
  input: ConnectorInspectionInput,
): Verdict | null {
  const check = checks[id];
  if (!check) throw new ConnectorScoringError(`no readiness check ${id}`);
  const outcome = check({
    bundle,
    kind: 'mcp-server',
    siteFacts: NO_SITE_FACTS,
    checkAnswers: null,
    lookups: failedLookups(
      { domain: new URL(input.serverUrl).hostname, brand: '' },
      NOT_ASKED,
    ),
  });
  const state = STATE_OF[outcome.status];
  return state === null
    ? null
    : {
        state,
        detail: detailSentence(outcome.reasonCode, outcome.details, METHOD),
      };
}

/** A rule's verdict with its directory's source and fix, or nothing. */
function result(
  input: ConnectorInspectionInput,
  id: ConnectorRuleId,
  verdict: Verdict | null,
): ConnectorCheckRuleResult[] {
  const rule = CONNECTOR_RULES.find((r) => r.id === id);
  if (!rule) throw new ConnectorScoringError(`no connector rule ${id}`);
  const sources: Partial<Record<string, string>> = rule.sources;
  const sourceUrl = sources[input.platform];
  if (verdict === null || sourceUrl === undefined) return [];
  const required = (rule.requiredOn as readonly string[]).includes(
    input.platform,
  );
  const state =
    verdict.state === 'failed' && !required ? 'warning' : verdict.state;
  return [
    {
      id: rule.id,
      title: rule.title,
      state,
      platforms: Object.keys(rule.sources).filter(
        (p): p is 'chatgpt' | 'claude' => p === 'chatgpt' || p === 'claude',
      ),
      sourceUrl,
      detail: verdict.detail,
      fix: state === 'passed' ? null : (verdict.fix ?? rule.fix),
    },
  ];
}

export function scoreConnectorInspection(
  input: ConnectorInspectionInput,
): ConnectorCheckRuleResult[] {
  const session = sessionBundle(input);
  const unread: Verdict = {
    state: 'couldnt_check',
    detail: UNREAD_SESSION[input.report.outcome],
  };
  const sessionVerdict = (id: SessionCheck & CatalogId) =>
    session ? readiness(mcpChecks, id, session, input) : unread;
  const toolVerdict = (check: (i: ConnectorInspectionInput) => Verdict) =>
    session ? check(input) : unread;

  const status = input.report.challenge?.status ?? null;
  const signIn = signInBundle(input);
  const signInVerdict = (id: SignInCheck & CatalogId): Verdict | null => {
    if (input.credential === 'api_key')
      return {
        state: 'couldnt_check',
        detail:
          'The check signed in with a test key, so OAuth sign-in was not read.',
      };
    if (status === null)
      return {
        state: 'couldnt_check',
        detail:
          'The MCP server could not be reached, so its sign-in was not read.',
      };
    // A server that answers without sign-in has no sign-in rules to meet.
    if (status !== 401) return null;
    return readiness(mcpAuthChecks, id, signIn, input);
  };

  // A directory takes only an https:// address, however the server answers.
  const serverVerdict: Verdict | null =
    new URL(input.serverUrl).protocol === 'https:'
      ? sessionVerdict('mcp-server')
      : {
          state: 'failed',
          detail: `The server's address is ${input.serverUrl}, and the directory takes only an https:// address.`,
        };

  return [
    ...result(input, 'mcp-server', serverVerdict),
    ...result(
      input,
      'mcp-transport-modern',
      sessionVerdict('mcp-transport-modern'),
    ),
    ...result(
      input,
      'mcp-server-identity',
      sessionVerdict('mcp-server-identity'),
    ),
    ...result(input, 'mcp-tool-naming', sessionVerdict('mcp-tool-naming')),
    ...result(input, 'tool-names-unique', toolVerdict(toolNamesUnique)),
    ...result(input, 'tool-name-length', toolVerdict(toolNameLength)),
    ...result(input, 'tool-titles', toolVerdict(toolTitles)),
    // Each directory's own hints: the readiness check asks for either.
    ...result(input, 'mcp-tool-annotations', toolVerdict(toolHints)),
    ...result(input, 'tool-catch-all', toolVerdict(toolCatchAll)),
    ...result(
      input,
      'tool-descriptions-match',
      toolVerdict(toolDescriptionsMatch),
    ),
    ...result(
      input,
      'mcp-resource-listing',
      sessionVerdict('mcp-resource-listing'),
    ),
    ...result(input, 'mcp-auth-mechanism', signInVerdict('mcp-auth-mechanism')),
    ...result(input, 'mcp-oauth-metadata', signInVerdict('mcp-oauth-metadata')),
    ...result(input, 'mcp-pkce-s256', signInVerdict('mcp-pkce-s256')),
    ...result(input, 'client-registration', clientRegistration(input)),
    ...result(input, 'public-pages', publicPages(input)),
    ...result(input, 'domain-verification', domainVerification(input)),
  ];
}

/** A rule or readiness check the scorer names does not exist: our bug. */
export class ConnectorScoringError extends Error {
  override readonly name = 'ConnectorScoringError';
}
