import {
  SIMULATION_PROJECT_FOLDER,
  type SimulationJourneyAction,
  type SimulationJourneyResponse,
  type SimulationJourneySite,
  type SimulationJourneyStage,
  type SimulationJourneyStep,
} from '@agentrail/contracts';
import { withoutQuery } from '@agentrail/contracts/site';
import { journeyCopy as copy } from './copy';

export type Journey = Exclude<
  SimulationJourneyResponse,
  { unavailable: string }
>;

/** A step and the stage it is in, which its words can depend on. */
export interface PlacedStep {
  step: SimulationJourneyStep;
  stage: SimulationJourneyStage;
}

/**
 * A step's identity on the page. Its step number alone is not one: a single
 * Codex call can open several pages, each its own step at that number.
 */
export function stepKey(step: SimulationJourneyStep) {
  return `${String(step.seq)}:${step.input}`;
}

/**
 * Every step in the order the agent took it. A stage the agent came back to
 * holds steps from before and after another stage's, so the order is the
 * log's, never the stages'.
 */
export function stepsInOrder(journey: Journey): PlacedStep[] {
  return journey.stages
    .flatMap((stage) =>
      stage.entries.flatMap((entry) =>
        entry.steps.map((step) => ({ step, stage: stage.stage })),
      ),
    )
    .sort((one, other) => one.step.seq - other.step.seq);
}

/**
 * An edited file's path as a read step names it: inside the project folder,
 * relative to it, so a file read and then edited is one file.
 */
export function projectPath(path: string) {
  return path.startsWith(`${SIMULATION_PROJECT_FOLDER}/`)
    ? path.slice(SIMULATION_PROJECT_FOLDER.length + 1)
    : path;
}

/** Seconds from the start as a clock: "4:31", or "1:04:31" past an hour. */
export function clock(total: number) {
  const seconds = Math.floor(total);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, '0');
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${String(minutes)}:${rest}`;
}

// The last part of a path: a file is known by its name on a chip.
function fileName(path: string) {
  return path.split('/').findLast((part) => part !== '') ?? path;
}

// How much of a search's words a chip shows before it folds them.
const QUERY_CHARS = 40;

function shortQuery(query: string) {
  return query.length > QUERY_CHARS
    ? `${query.slice(0, QUERY_CHARS).trimEnd()}…`
    : query;
}

/**
 * An address without its scheme or its query, its middle folded when it is
 * long: `mailer.example/docs/…/idempotency-keys`. The query is left off as the
 * Network tab leaves it off (`withoutQuery`): it can hold a token minted
 * during the run.
 */
export function shortAddress(url: string) {
  const parts = withoutQuery(url)
    .replace(/^[a-z]+:\/\//i, '')
    .split('/');
  return parts.length > 4
    ? [parts[0], parts[1], '…', parts.at(-1)].join('/')
    : parts.join('/');
}

type Labelled = (
  step: SimulationJourneyStep,
  stage: SimulationJourneyStage,
) => string;

const { labels } = copy;

// A step known by what it was about when the rules could read it.
const about =
  (none: string, named: (subject: string) => string): Labelled =>
  (step) =>
    step.subject === null ? none : named(step.subject);

// What a step did as one step; `stepLabel` adds the count of a collapsed one.
const ACTION_LABELS: Readonly<Record<SimulationJourneyAction, Labelled>> = {
  read_project: about(labels.readProject, (path) =>
    labels.readFile(fileName(path)),
  ),
  read_package_docs: about(labels.readPackageDocs, (subject) =>
    labels.readDocs(spoken(subjectsOf(subject))),
  ),
  install: about(labels.installedPackages, labels.installed),
  edit_files: (step) =>
    step.subject === null
      ? labels.editedFiles
      : labels.edited(
          fileName(subjectsOf(step.subject)[0] ?? step.subject),
          subjectsOf(step.subject).length - 1,
        ),
  check: (step) =>
    step.check === null ? labels.check : labels.checks[step.check],
  web_search: (step) =>
    labels.searched(
      shortQuery(step.web?.kind === 'search' ? step.web.query : step.input),
    ),
  web_fetch: (step) =>
    shortAddress(step.web?.kind === 'page' ? step.web.url : step.input),
  // A browser call that reached no page read the one it was on.
  browse: (step) =>
    step.subject !== null
      ? labels.opened(shortAddress(step.subject))
      : step.web?.kind === 'page'
        ? labels.readPage
        : browserAction(step),
  mcp_call: about(labels.calledMcp, labels.called),
  command: () => labels.command,
  // A message is shown only for comparing products or choosing one.
  message: (step, stage) => {
    if (stage === 'compare')
      return about(labels.comparedProducts, labels.compared)(step, stage);
    if (stage === 'decide')
      return about(labels.choseProduct, labels.chose)(step, stage);
    return labels.message;
  },
  final_answer: () => labels.finalAnswer,
};

// A collapsed step names each distinct thing it was about, joined with ", ".
function subjectsOf(subject: string) {
  return subject.split(', ');
}

// Names as a sentence says them: "next", "next and mailer", "a, b and c".
function spoken(names: readonly string[]) {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * A step's label on its chip, in plain words: what it did and what it was
 * about, never the command or input it ran. A collapsed step says how many
 * it stands for, unless it already names several things (files, packages),
 * and reading the project names no one file then.
 */
export function stepLabel(
  step: SimulationJourneyStep,
  stage: SimulationJourneyStage,
) {
  const label = ACTION_LABELS[step.action](step, stage);
  const several = step.subject !== null && subjectsOf(step.subject).length > 1;
  if (step.count === 1 || several) return label;
  if (step.action === 'read_project')
    return labels.times(labels.readProject, step.count);
  return labels.times(label, step.count);
}

/** Whose site a page is on: the workspace's, a competitor's, or a bare host. */
export function siteName(site: SimulationJourneySite) {
  if (site.kind === 'workspace_product') return copy.yourSite;
  if (site.kind === 'competitor') return site.name;
  return site.host;
}

/**
 * A browser call that reached no page and had none open: what it did to the
 * browser, read from its tool (`mcp__playwright__browser_tabs` with
 * `{"action":"list"}`), so the step never reads as code. A page that failed
 * to load reads as that.
 */
function browserAction(step: SimulationJourneyStep): string {
  if (step.failed) return labels.pageDidNotLoad;
  const tool = step.tool?.split('__').at(-1) ?? '';
  if (tool === 'browser_tabs') {
    const action = /"action"\s*:\s*"(\w+)"/u.exec(step.input)?.[1];
    if (action === 'list') return labels.browserActions.listedTabs;
    if (action === 'new') return labels.browserActions.openedTab;
    if (action === 'select') return labels.browserActions.switchedTab;
    if (action === 'close') return labels.browserActions.closedTab;
  }
  if (tool === 'browser_close') return labels.browserActions.closedBrowser;
  if (tool === 'browser_install') return labels.browserActions.installedBrowser;
  if (tool === 'browser_resize') return labels.browserActions.resized;
  return labels.browsed;
}
