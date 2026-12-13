import type {
  GetStartedChecklist,
  GetStartedReason,
  GetStartedState,
  GetStartedStepId,
  OrganizationRole,
} from '@agentrail/contracts';
import { routes } from '../../lib/routes';

/**
 * `open` when this person may act on the step; `admin_sets_up` for a Member
 * on a step only an Admin can set up.
 */
export type StepAction = 'open' | 'admin_sets_up';

export interface StepRow {
  readonly id: GetStartedStepId;
  readonly applies: GetStartedChecklist['steps'][number]['applies'];
  readonly state: GetStartedState;
  readonly reason: GetStartedReason | null;
  /** The page where the step is done. */
  readonly href: string;
  readonly action: StepAction;
}

export interface ChecklistView {
  /** Every step, in the checklist's order. */
  readonly steps: readonly StepRow[];
  /** The steps that apply, in the checklist's order. */
  readonly applying: readonly StepRow[];
  /** Steps the Brand Vault decides, before research has published it. */
  readonly pendingResearch: readonly StepRow[];
  readonly notNeeded: readonly StepRow[];
  /** Of the steps that apply: those done, all of them, those needing attention. */
  readonly done: number;
  readonly total: number;
  readonly attention: number;
  /**
   * Whether the sidebar shows the section: some step that applies is not
   * done. A recorded close does not hide an unfinished checklist.
   */
  readonly visible: boolean;
}

/**
 * Steps only an Admin can act on. A readiness scan and a test report are
 * anyone's; connecting an agent is each person's own.
 */
const ADMIN_STEPS: ReadonlySet<GetStartedStepId> = new Set([
  'research',
  'github',
  'every_request',
  'browser_script',
  'servers',
  'sign_in',
  'mcp_calls',
  'feedback_setup',
]);

/**
 * The page that corrects a step that does not apply, when one exists. The
 * Brand Vault and readiness settings are an Admin's to change. A reason that
 * is the organization's own choice, or that only says a step needs attention,
 * has no page.
 */
export function correctionHref(reason: GetStartedReason): string | null {
  switch (reason) {
    case 'no_web_surface':
    case 'no_server_surface':
    case 'no_sign_in_surface':
    case 'no_mcp_server':
      return routes.brandVault;
    case 'readiness_off':
      return routes.agentReadinessSettings;
    case 'agent_access_off':
    case 'research_failed':
    case 'browser_only':
    case 'github_paused':
      return null;
  }
}

/**
 * The page a click on this step opens. Null when this person has no page for
 * it: a Member on a step only an Admin sets up, a step still waiting on
 * research, or a step that does not apply and nothing elsewhere corrects it.
 * A finished step still opens the page where it was done.
 */
export function stepDestination(
  row: StepRow,
  role: OrganizationRole,
): string | null {
  if (row.applies === 'waiting_on_research') return null;
  if (row.applies === 'no') {
    if (role !== 'admin' || row.reason === null) return null;
    return correctionHref(row.reason);
  }
  if (row.action === 'admin_sets_up') return null;
  return row.href;
}

const DESTINATIONS: Record<GetStartedStepId, string> = {
  research: routes.brandVault,
  github: routes.integrations,
  every_request: routes.sources,
  browser_script: routes.sources,
  servers: routes.sources,
  sign_in: routes.sources,
  mcp_calls: routes.sources,
  readiness_scan: routes.agentReadiness,
  feedback_setup: routes.feedback,
  test_report: routes.feedback,
  own_agent: routes.agents,
};

export function checklistView(
  checklist: GetStartedChecklist,
  role: OrganizationRole,
): ChecklistView {
  const rows = checklist.steps.map((step) => ({
    step,
    row: {
      id: step.id,
      applies: step.applies,
      state: step.state,
      reason: step.reason,
      href: DESTINATIONS[step.id],
      action:
        role !== 'admin' && ADMIN_STEPS.has(step.id) ? 'admin_sets_up' : 'open',
    } satisfies StepRow,
  }));
  const applying = rows
    .filter(({ step }) => step.applies === 'yes')
    .map(({ row }) => row);
  const done = applying.filter((row) => row.state === 'done').length;
  return {
    steps: rows.map(({ row }) => row),
    applying,
    pendingResearch: rows
      .filter(({ step }) => step.applies === 'waiting_on_research')
      .map(({ row }) => row),
    notNeeded: rows
      .filter(({ step }) => step.applies === 'no')
      .map(({ row }) => row),
    done,
    total: applying.length,
    attention: applying.filter((row) => row.state === 'attention').length,
    visible: done < applying.length,
  };
}

/**
 * The step `?step=` names, from the whole list; otherwise the first step
 * that applies and is not done, then the first that applies.
 */
export function selectedStep(
  view: ChecklistView,
  param: string | null,
): StepRow | undefined {
  return (
    view.steps.find((row) => row.id === param) ??
    view.applying.find((row) => row.state !== 'done') ??
    view.applying[0]
  );
}
