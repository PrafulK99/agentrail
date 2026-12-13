import {
  recordingGap,
  type BrandSurfaceKind,
  type GetStartedChecklist,
  type GetStartedReason,
  type GetStartedState,
  type GetStartedStep,
  type GetStartedStepId,
  type JourneySourceKind,
  type JourneySurface,
} from '@agentrail/contracts';

/**
 * The Get started checklist's rules, worked out from evidence the service reads. Pure, so every rule
 * is one row of a table.
 */

/** A live source: revoked ones never reach here. */
export interface SourceEvidence {
  readonly kind: JourneySourceKind;
  /** When it last sent events; null until it first does. */
  readonly lastSeenAt: string | null;
  /** What it says it is set up to capture. */
  readonly surfaces: readonly JourneySurface[];
}

export interface ChecklistEvidence {
  /**
   * The surface kinds under the company and its products in the Brand
   * Vault's current version; undefined before research publishes the first.
   */
  readonly surfaceKinds: ReadonlySet<BrandSurfaceKind> | undefined;
  /** The newest research run's status; null when none has run. */
  readonly research: 'running' | 'failed' | 'finished' | null;
  readonly sources: readonly SourceEvidence[];
  /** The live GitHub connection's status; null when there is none. */
  readonly github: 'connected' | 'paused' | null;
  readonly readiness: {
    /** Whether agent readiness is on for the workspace. */
    readonly enabled: boolean;
    /** Whether any scan has ended, deleted ones included. */
    readonly ended: boolean;
    /** Whether a scan is waiting, running or scoring. */
    readonly active: boolean;
  };
  readonly feedback: {
    /**
     * Whether one live project, accepting and not suspended, has a live
     * placement or has received a real report: the feedback page's "Next
     * step" is then gone for it.
     */
    readonly invited: boolean;
    /** Whether a live project is accepting and not suspended. */
    readonly accepting: boolean;
    /** Whether any live project has received a report, tests included. */
    readonly reported: boolean;
  };
  readonly agent: {
    /** Whether the organization allows agent access. */
    readonly accessEnabled: boolean;
    /** Whether the caller has a live connected agent. */
    readonly connected: boolean;
  };
}

/** The sources that see every request: an edge, or a platform's logs. */
const EVERY_REQUEST_KINDS: ReadonlySet<JourneySourceKind> = new Set([
  'edge',
  'cloudflare_logs',
  'vercel_logs',
]);

function step(
  id: GetStartedStepId,
  state: GetStartedState,
  reason: GetStartedReason | null = null,
): GetStartedStep {
  return { id, applies: 'yes', state, reason };
}

function notApplying(
  id: GetStartedStepId,
  applies: 'no' | 'waiting_on_research',
  reason: GetStartedReason | null,
): GetStartedStep {
  return { id, applies, state: 'to_do', reason };
}

/** Done once one has sent; waiting while one is installed and silent. */
function installedState(sources: readonly SourceEvidence[]): GetStartedState {
  if (sources.some((source) => source.lastSeenAt !== null)) return 'done';
  return sources.length > 0 ? 'waiting' : 'to_do';
}

/**
 * Whether the Brand Vault lists any of these surfaces; undefined before its
 * first version, when only research can say.
 */
function listed(
  evidence: ChecklistEvidence,
  kinds: readonly BrandSurfaceKind[],
): boolean | undefined {
  const { surfaceKinds } = evidence;
  if (surfaceKinds === undefined) return undefined;
  return kinds.some((kind) => surfaceKinds.has(kind));
}

/**
 * A step nothing installed makes apply: the Brand Vault decides once research
 * has published its first version, and until then the step waits on research.
 */
function vaultStep(
  id: GetStartedStepId,
  evidence: ChecklistEvidence,
  surfaces: readonly BrandSurfaceKind[],
  missing: GetStartedReason,
): GetStartedStep {
  const vault = listed(evidence, surfaces);
  if (vault === undefined) return notApplying(id, 'waiting_on_research', null);
  return vault ? step(id, 'to_do') : notApplying(id, 'no', missing);
}

/**
 * A step a source of its own kind makes apply. What is installed wins over
 * research and the Brand Vault (owner, 2026-11-17); with nothing installed,
 * the Brand Vault decides, once research has published.
 */
function sourceStep(
  id: GetStartedStepId,
  evidence: ChecklistEvidence,
  kind: JourneySourceKind,
  surfaces: readonly BrandSurfaceKind[],
  missing: GetStartedReason,
): GetStartedStep {
  const installed = evidence.sources.filter((source) => source.kind === kind);
  if (installed.length > 0) return step(id, installedState(installed));
  return vaultStep(id, evidence, surfaces, missing);
}

/**
 * A step a sending source proves by what it captures: sign-in or MCP calls.
 * A source that has sent and reports the surface makes the step apply and
 * done, whatever the Brand Vault says.
 */
function captureStep(
  id: GetStartedStepId,
  evidence: ChecklistEvidence,
  capture: JourneySurface,
  surfaces: readonly BrandSurfaceKind[],
  missing: GetStartedReason,
): GetStartedStep {
  const capturing = evidence.sources.some(
    (source) => source.lastSeenAt !== null && source.surfaces.includes(capture),
  );
  if (capturing) return step(id, 'done');
  return vaultStep(id, evidence, surfaces, missing);
}

function research(evidence: ChecklistEvidence): GetStartedStep {
  if (evidence.research === 'failed')
    return step('research', 'attention', 'research_failed');
  if (evidence.surfaceKinds !== undefined) return step('research', 'done');
  return step(
    'research',
    evidence.research === 'running' ? 'waiting' : 'to_do',
  );
}

function github(evidence: ChecklistEvidence): GetStartedStep {
  switch (evidence.github) {
    case 'paused':
      return step('github', 'attention', 'github_paused');
    case 'connected':
      return step('github', 'done');
    case null:
      return step('github', 'to_do');
  }
}

/**
 * Off, no scan can start, so the step does not apply. Done once a scan has
 * ended, as the readiness schedule's "scanned before" counts deleted ones;
 * waiting while the first is under way.
 */
function readinessScan({ readiness }: ChecklistEvidence): GetStartedStep {
  if (!readiness.enabled)
    return notApplying('readiness_scan', 'no', 'readiness_off');
  if (readiness.ended) return step('readiness_scan', 'done');
  return step('readiness_scan', readiness.active ? 'waiting' : 'to_do');
}

/**
 * The feedback page's "Next step" (`SetupBrief`), for the workspace, with
 * one difference on purpose: a test report also hides the Next step, but it
 * does not complete this step, which waits for a placement or a real report.
 */
function feedbackSetup({ feedback }: ChecklistEvidence): GetStartedStep {
  if (feedback.invited) return step('feedback_setup', 'done');
  return step('feedback_setup', feedback.accepting ? 'waiting' : 'to_do');
}

/** Any report proves the address works; a test is sent for just that. */
function testReport({ feedback }: ChecklistEvidence): GetStartedStep {
  return step('test_report', feedback.reported ? 'done' : 'to_do');
}

/** The only personal step: the caller's own connections. */
function ownAgent({ agent }: ChecklistEvidence): GetStartedStep {
  if (!agent.accessEnabled)
    return notApplying('own_agent', 'no', 'agent_access_off');
  return step('own_agent', agent.connected ? 'done' : 'to_do');
}

function everyRequest(evidence: ChecklistEvidence): GetStartedStep {
  if (recordingGap(evidence.sources) !== null)
    return step('every_request', 'attention', 'browser_only');
  return step(
    'every_request',
    installedState(
      evidence.sources.filter((source) => EVERY_REQUEST_KINDS.has(source.kind)),
    ),
  );
}

/** The steps; whether the section was closed is the onboarding row's. */
export function checklistOf(
  evidence: ChecklistEvidence,
): Omit<GetStartedChecklist, 'closed'> {
  return {
    steps: [
      research(evidence),
      github(evidence),
      everyRequest(evidence),
      sourceStep(
        'browser_script',
        evidence,
        'browser',
        ['website', 'web_app'],
        'no_web_surface',
      ),
      sourceStep(
        'servers',
        evidence,
        'node',
        ['api', 'web_app', 'sign_up', 'mcp_server'],
        'no_server_surface',
      ),
      captureStep(
        'sign_in',
        evidence,
        'auth',
        ['sign_up', 'web_app'],
        'no_sign_in_surface',
      ),
      captureStep(
        'mcp_calls',
        evidence,
        'mcp',
        ['mcp_server'],
        'no_mcp_server',
      ),
      readinessScan(evidence),
      feedbackSetup(evidence),
      testReport(evidence),
      ownAgent(evidence),
    ],
  };
}
