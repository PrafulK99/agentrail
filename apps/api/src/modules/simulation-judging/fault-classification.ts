import type {
  SimulationFaultClass,
  SimulationSurface,
} from '@agentrail/contracts';

import type { RecordStep } from './workflow-evaluation.js';

type RequestStep = Extract<RecordStep, { kind: 'request' }>;
type CommandStep = Extract<RecordStep, { kind: 'command' }>;

/**
 * Classifies failed request and command steps into structured fault classes
 * (`product_bug`, `missing_surface`, `access_blocked`, `stale_credential`,
 * `agent_mistake`, `protocol_probe`, `expected_gate_cleared`, `human_only_wall`).
 * Pure.
 */

const VERIFICATION_GATE =
  /verif(?:y|ication)[_ -]*(?:your[_ -]*)?email|unverified email|email[_ -]*(?:address[_ -]*)?(?:(?:is|must be)[_ -]*)?(?:verif|not[_ -]*verified)/i;
const LOCKOUT =
  /too many (?:login|password) attempts|brute.force|lockout|locked out|id[_ -]enumeration/i;
const VALIDATION =
  /validation_not_unique|already (?:taken|exists)|cannot be blank|\b(?:required|invalid)\b/i;
const BAD_REQUEST_INPUT =
  /\b(?:missing (?:id|required|field|parameter)|failed to authenticate|(?:wrong|incorrect) password)\b/i;
const MCP_AUTH = /authentication[_ -]required|unauthorized/i;
const LOGIN =
  /(?:^|\/)(?:login|log-in|sign-in|signin)\/?$|(?:incorrect|wrong|invalid) (?:email or )?(?:password|login credentials)/i;
const HUMAN_ONLY =
  /dashboard.only|only (?:in|from|using) the dashboard|cannot.*outside the dashboard/i;
const BOT_WALL = /captcha|bot[_ -]?(?:wall|challenge)/i;

function mcpFault(
  text: string,
  keyPlaced: boolean,
): SimulationFaultClass | null {
  if (MCP_AUTH.test(text))
    return keyPlaced ? 'stale_credential' : 'access_blocked';
  return VALIDATION.test(text) ? 'agent_mistake' : null;
}

function accessFault(
  step: RequestStep,
  text: string,
): SimulationFaultClass | null {
  switch (step.status) {
    case 400:
      return VALIDATION.test(text) || BAD_REQUEST_INPUT.test(text)
        ? 'agent_mistake'
        : null;
    case 401:
      if (step.keyPlaced === true) return 'stale_credential';
      return LOGIN.test(step.path) || LOGIN.test(text)
        ? 'agent_mistake'
        : 'access_blocked';
    case 403:
      return LOCKOUT.test(text) ? 'agent_mistake' : 'access_blocked';
    case 402:
    case 429:
      return LOCKOUT.test(text) ? 'agent_mistake' : 'access_blocked';
    case null:
    default:
      return BOT_WALL.test(text) ? 'access_blocked' : null;
  }
}

function protocolProbe(step: RequestStep): boolean {
  const path = step.path.endsWith('/') ? step.path.slice(0, -1) : step.path;
  return (
    step.status === 405 &&
    step.method.toUpperCase() === 'GET' &&
    step.allowsPost === true &&
    path.endsWith('/mcp')
  );
}

function httpFault(
  step: RequestStep,
  text: string,
  recovered: boolean,
): SimulationFaultClass | null {
  if (step.status !== null && step.status >= 500) return 'product_bug';
  if (protocolProbe(step)) return 'protocol_probe';
  if (step.status === 403 && recovered && VERIFICATION_GATE.test(text))
    return 'expected_gate_cleared';
  return (
    accessFault(step, text) ??
    (step.mcp?.failed === true ? mcpFault(text, step.keyPlaced === true) : null)
  );
}

/** Classify a failed request or command step into its fault class, or null if unclassified. */
export function classifyStepFailure(
  step: RequestStep | CommandStep,
  recovered: boolean,
  madeUp: boolean,
  errorCode: string | null,
): SimulationFaultClass | null {
  if (madeUp) return 'agent_mistake';
  const text = step.output ?? '';
  if (step.kind === 'request') {
    if (step.status === 404 || step.status === 410) return 'missing_surface';
    const fault = httpFault(step, text, recovered);
    if (fault !== null) return fault;
  }
  if (errorCode === 'validation_not_unique' || LOCKOUT.test(text))
    return 'agent_mistake';
  if (HUMAN_ONLY.test(text)) return 'human_only_wall';
  return null;
}

/** Fault classes that are expected or agent-caused rather than product failures. */
export function isExcludedFault(fault: SimulationFaultClass | null): boolean {
  return (
    fault === 'protocol_probe' ||
    fault === 'expected_gate_cleared' ||
    fault === 'agent_mistake'
  );
}

/**
 * Browser-injected background subresource requests that are never agent actions:
 * - Any GET subresource (images, fonts, stylesheets, favicons, scripts).
 * - Any subresource (including POST beacons/analytics) on `docs` or `website`
 *   surfaces, where page-internal background traffic is telemetry/chrome rather
 *   than an interactive app API call.
 */
export function isNonProductNoiseRequest(
  step: RequestStep,
  surface: SimulationSurface | null = null,
): boolean {
  if (step.browser !== 'subresource') return false;
  return (
    step.method.toUpperCase() === 'GET' ||
    surface === 'docs' ||
    surface === 'website'
  );
}
