import {
  isProductHost,
  writtenWorkflowContent,
  type AttemptFound,
  type CitedEvent,
  type SimulationSurface,
  type WorkflowContent,
  type WorkflowContentV1,
  type WorkflowEventRef,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import { z } from 'zod';

import {
  workflowWriterAnswerSchema,
  workflowWriterMessages,
  type WorkflowWriterInput,
} from '../../prompts/setup-generation/workflow-writer.js';
import type {
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../ports/setup-generation.js';
import { accessibleName } from '../../domain/accessible-name.js';
import { pagePath, pathMatches } from '../../domain/request-path.js';
import { safeServerName } from '../simulations/mcp-server-name.js';
import { readAnswer } from './workflow-drafting.js';
import {
  eventLine,
  oneLine,
  surfaceWords,
} from '../simulation-judging/judged-events.js';
import {
  evaluateWorkflow,
  type JudgedRecord,
  type RecordStep,
} from '../simulation-judging/workflow-evaluation.js';

/**
 * The workflow writer's code half: the events the model chooses
 * among, and everything built from its choice. The model only says which
 * events are the steps, which one shows the job done, and which pieces of
 * them belong to that recording alone; every match and signal is built
 * here from the recorded event itself, so a path, a command or a tool name
 * is never written by a model.
 */

/** Where the events came from: an attempt's record or a run's. */
export interface RecordSource {
  readonly record: WorkflowEventRef['record'];
  readonly id: string;
}

/**
 * Where the product is: its hosts (`isProductHost` entries), its MCP
 * servers by name, and its command-line binaries.
 */
export interface ProductReach {
  readonly hosts: readonly string[];
  readonly mcpServers: readonly string[];
  readonly binaries: readonly string[];
}

/** One event offered to the model, and the record line it rests on. */
export interface WriterEvent {
  /** `E1`, `E2`, … in the record's order (located mode: ``, …). */
  readonly id: string;
  readonly text: string;
  readonly cite: CitedEvent;
  readonly made: StepMade;
}

/** What a chosen event makes: its match, and how it reads done. */
type StepMade =
  | {
      readonly kind: 'request';
      readonly method: string;
      readonly host: string;
      readonly path: string;
      readonly byBrowser: boolean;
    }
  | {
      readonly kind: 'command';
      readonly binary: string;
      readonly args: readonly string[];
    }
  | {
      readonly kind: 'mcp_call';
      readonly server: string;
      readonly tool: string;
    }
  | {
      readonly kind: 'browser';
      readonly host: string;
      readonly path: string;
      readonly action: string;
      /** The page the control opened (`pagePath`), when the recording showed one. */
      readonly leadsTo?: string;
    };

/**
 * The record's steps from the agent's phase that can be a job's step: a
 * request to one of the product's hosts (not a page's own fetch of a
 * script, style or image), a command, a page action, an MCP call. A record
 * holds only the agent's phase (`recordFromParts`), so nothing before the
 * agent started is offered.
 */
export function recordEvents(
  record: JudgedRecord,
  product: ProductReach,
  surface: SimulationSurface,
): WriterEvent[] {
  const events: WriterEvent[] = [];
  for (const step of record.steps) {
    const made = withLeadsTo(stepMade(step, product), step, record);
    if (made === undefined || !onSurface(made, surface)) continue;
    events.push({
      id: `E${String(events.length + 1)}`,
      text: eventLine(step),
      cite: citeOf(step),
      made,
    });
  }
  return events;
}

function stepMade(
  step: RecordStep,
  product: ProductReach,
): StepMade | undefined {
  switch (step.kind) {
    case 'request':
      if (!isProductHost(product.hosts, step.host, step.path)) return undefined;
      // A page's own fetch of a script, style or image, and a browser's
      // preflight, are never something the agent did.
      if (step.browser === 'subresource' && step.method.toUpperCase() === 'GET')
        return undefined;
      if (['OPTIONS', 'HEAD'].includes(step.method.toUpperCase()))
        return undefined;
      return {
        kind: 'request',
        method: step.method.toUpperCase(),
        host: step.host,
        path: step.path,
        byBrowser: step.browser !== null,
      };
    case 'command':
      // Only the product's own command line: `curl`, `jq` and the shell's
      // plumbing are how the agent looked, never a step of the job.
      if (!product.binaries.includes(step.binary)) return undefined;
      return { kind: 'command', binary: step.binary, args: step.args };
    case 'mcp_call':
      // Only the product's own servers: the browser's tools (their page
      // actions are `browser` steps) and the recorder's `report` and
      // `read_mail` are ours, never a step of the job.
      if (!product.mcpServers.includes(step.server)) return undefined;
      return { kind: 'mcp_call', server: step.server, tool: step.tool };
    case 'browser':
      return {
        kind: 'browser',
        host: step.host,
        path: step.path,
        action: accessibleName(step.action),
      };
    case 'package_install':
      // Installing is getting access, never a step of the job.
      return undefined;
  }
}

/**
 * A successful click's destination: another page on the same host that the
 * click's own call showed, so a run that opens that page itself also
 * reaches the step.
 */
function withLeadsTo(
  made: StepMade | undefined,
  step: RecordStep,
  record: JudgedRecord,
): StepMade | undefined {
  if (made?.kind !== 'browser' || step.kind !== 'browser') return made;
  if (step.succeeded !== true) return made;
  // Only the page the click's own call showed: a page shown by a later
  // call (the agent typing an address) is not where the control leads.
  const shown = record.pagesShown.find((page) => {
    if (page.seq !== step.seq) return false;
    const url = URL.parse(page.url);
    return (
      url !== null &&
      hostOf(page.url) === made.host &&
      pagePath(url) !== made.path
    );
  });
  return shown === undefined
    ? made
    : { ...made, leadsTo: pagePath(new URL(shown.url)) };
}

/**
 * Every event cites the agent's stream row it happened at, the `seq`
 * judging's own signal results cite: a request is placed at the last row
 * that began before the proxy received it (`recordFromParts`). The step's
 * match names the exact request, so the row is where, not which.
 */
function citeOf(step: RecordStep): CitedEvent {
  return { file: 'stream', seq: step.seq };
}

/** The located report's steps that carry a `found`, numbered `…`. */
export function locatedEvents(
  product: ProductReach,
  surface: SimulationSurface,
  steps: readonly {
    readonly action: string;
    readonly where: string;
    readonly saw: string;
    readonly event: CitedEvent;
    readonly found: AttemptFound | null;
  }[],
): WriterEvent[] {
  return steps
    .flatMap((step) =>
      step.found !== null &&
      foundIsTheProducts(step.found, product) &&
      onSurface(foundMade(step.found), surface)
        ? [{ step, found: step.found }]
        : [],
    )
    .map(({ step, found }, index) => ({
      id: `R${String(index + 1)}`,
      text: `found ${foundText(found)} (${step.where}; saw: ${oneLine(step.saw)})`,
      cite: step.event,
      made: foundMade(found),
    }));
}

/**
 * The parts of a located step the report check did not compare with its
 * cited event (it compares the path, control, binary, first argument and
 * tool, `job-task.ts`): a request's or page's host is the product's, and an
 * MCP call's server is the product's. A step that fails is not offered.
 */
function foundIsTheProducts(
  found: AttemptFound,
  product: ProductReach,
): boolean {
  switch (found.kind) {
    case 'request':
    case 'browser':
      return isProductHost(product.hosts, found.host, found.path);
    case 'mcp_call':
      // A report from before servers were named safely names the server
      // as its configuration then did: read through the same rule.
      return product.mcpServers.includes(safeServerName(found.server));
    case 'command':
      return true;
  }
}

function foundText(found: AttemptFound): string {
  switch (found.kind) {
    case 'request':
      return `request ${found.method} ${found.host}${found.path}`;
    case 'command':
      return `command ${[found.binary, ...found.args].join(' ')}`;
    case 'browser':
      return `page ${found.host}${found.path}, control "${found.control}"`;
    case 'mcp_call':
      return `mcp ${found.server}.${found.tool}`;
  }
}

/**
 * A located command's placeholders are in angle brackets (`attemptFoundSchema`):
 * its leading arguments stop before the first one.
 */
function foundMade(found: AttemptFound): StepMade {
  switch (found.kind) {
    case 'request':
      return {
        kind: 'request',
        method: found.method.toUpperCase(),
        host: found.host.toLowerCase(),
        path: found.path,
        byBrowser: false,
      };
    case 'command': {
      const placeholder = found.args.findIndex((arg) => /<[^>]+>/.test(arg));
      return {
        kind: 'command',
        binary: found.binary,
        args:
          placeholder === -1 ? found.args : found.args.slice(0, placeholder),
      };
    }
    case 'browser':
      return {
        kind: 'browser',
        host: found.host.toLowerCase(),
        path: found.path,
        action: accessibleName(found.control),
      };
    case 'mcp_call':
      return {
        kind: 'mcp_call',
        server: safeServerName(found.server),
        tool: found.tool,
      };
  }
}

export type WriterAnswer = z.infer<
  ReturnType<typeof workflowWriterAnswerSchema>
>;

export type WrittenWorkflow =
  | { readonly kind: 'written'; readonly content: WorkflowContent }
  /** The model chose no step: the job was done another way, or not shown. */
  | { readonly kind: 'no_steps' }
  | { readonly kind: 'problems'; readonly problems: readonly string[] };

/**
 * The answer, built into a version 2 document by code. Every problem is
 * sent back for the retry; nothing is guessed.
 */
export function buildFromAnswer(input: {
  readonly answer: WriterAnswer;
  readonly events: readonly WriterEvent[];
  readonly surface: SimulationSurface;
  readonly source: RecordSource;
  readonly writtenFrom: Extract<
    WorkflowContent['writtenFrom'],
    { kind: 'attempt' } | { kind: 'run' }
  >;
  readonly job: { readonly text: string; readonly outcome: string };
}): WrittenWorkflow {
  const { answer, events, surface, source } = input;
  if (answer.steps.length === 0) return { kind: 'no_steps' };
  const problems: string[] = [];
  const byId = new Map(events.map((event) => [event.id, event]));
  const chosenSteps = answer.steps.flatMap((chosen, index) => {
    const event = byId.get(chosen.event);
    if (event === undefined) {
      problems.push(
        `Step ${String(index + 1)} names ${chosen.event}, which is not one of the events given.`,
      );
      return [];
    }
    if (chosen.title.trim().length === 0)
      problems.push(
        `Step ${String(index + 1)} has no title: say in plain words what it does.`,
      );
    const named = chosen.varies.find((piece) =>
      namesPiece(chosen.title, piece),
    );
    if (named !== undefined)
      problems.push(
        `Step ${String(index + 1)}'s title names "${named}", which only this attempt had: say what the step does, not this attempt's value.`,
      );
    if (!onSurface(event.made, surface))
      problems.push(
        `Step ${String(index + 1)} (${event.id}) is not done on ${surfaceWords(surface)}: choose only events on ${surfaceWords(surface)}.`,
      );
    const varied = withVaries(event.made, chosen.varies);
    for (const missing of varied.missing)
      problems.push(
        `Step ${String(index + 1)}: "${missing}" is not in ${event.id}'s path or arguments. Copy each varying piece character for character, or leave it out.`,
      );
    return [
      {
        title: chosen.title.trim(),
        eventIds: [event.id],
        made: varied.made,
        cites: [{ record: source.record, id: source.id, ...event.cite }],
      },
    ];
  });
  // The same operation done again right after (two answers added, one call
  // each) is one step: a workflow says what to do, not how many times.
  const collapsed: (typeof chosenSteps)[number][] = [];
  for (const each of chosenSteps) {
    const last = collapsed.at(-1);
    if (
      last !== undefined &&
      JSON.stringify(matchOf(last.made)) === JSON.stringify(matchOf(each.made))
    )
      collapsed[collapsed.length - 1] = {
        ...last,
        eventIds: [...last.eventIds, ...each.eventIds],
        cites: [...last.cites, ...each.cites],
      };
    else collapsed.push(each);
  }
  const steps = collapsed.map((each, index) => {
    const key = `s${String(index + 1)}`;
    return {
      key,
      eventIds: each.eventIds,
      made: each.made,
      step: {
        key,
        title: each.title,
        cites: each.cites,
        alternatives: [{ key: `${key}a`, surface, match: matchOf(each.made) }],
      },
    };
  });
  let doneBy: (typeof steps)[number] | undefined;
  if (answer.done_by !== 'none') {
    const doneEvent = byId.get(answer.done_by);
    if (doneEvent === undefined)
      problems.push(
        `"done_by" is ${answer.done_by}, which is not one of the events given.`,
      );
    else
      // The event, or a repeat of the same operation as one of the steps (the
      // second answer added, when the step is "add an answer"). When the model
      // names a real non-step confirmation event (e.g. a later read), fall back
      // to confirming the last step via done judgement rather than dropping the
      // workflow.
      doneBy =
        steps.find(({ eventIds }) => eventIds.includes(answer.done_by)) ??
        steps.find(({ made }) => repeats(made, doneEvent.made));
  }
  if (problems.length > 0) return { kind: 'problems', problems };
  const confirmed = doneBy ?? steps.at(-1);
  if (confirmed === undefined) return { kind: 'no_steps' };
  const signal = signalOf(doneBy?.made);
  const content = writtenWorkflowContent({
    schemaVersion: 2,
    job: input.job,
    writtenFrom: input.writtenFrom,
    steps: steps.map(({ step }) => step),
    results: [
      {
        key: 'r1',
        title: input.job.outcome,
        confirms: confirmed.key,
        signals: [{ key: 'r1a', ...signal }],
      },
    ],
    claimKeys: [],
    seed: [],
  });
  return { kind: 'written', content };
}

/**
 * Whether an event is done on the workflow's surface: the API is a request
 * not sent by the browser, the CLI a command, the MCP server an MCP call,
 * the web app, the public website and the sign-up page a page action or a
 * request the page sent. A workflow on any other surface is never written
 * from a record.
 */
function onSurface(made: StepMade, surface: SimulationSurface): boolean {
  if (surface === 'api') return made.kind === 'request' && !made.byBrowser;
  if (surface === 'cli') return made.kind === 'command';
  if (surface === 'mcp_server') return made.kind === 'mcp_call';
  if (surface === 'web_app' || surface === 'website' || surface === 'sign_up')
    return (
      made.kind === 'browser' || (made.kind === 'request' && made.byBrowser)
    );
  return false;
}

/**
 * The pieces only this recording had: in a path, each segment holding one
 * becomes a `{…}` placeholder, as an OpenAPI template is matched; among a
 * command's arguments, the leading ones stop before the first holding one.
 */
function withVaries(
  made: StepMade,
  varies: readonly string[],
): { made: StepMade; missing: string[] } {
  const missing: string[] = [];
  const wanted = varies.filter((piece) => piece.length > 0);
  if (made.kind === 'request' || made.kind === 'browser') {
    const path = templated(made.path, wanted);
    const leadsTo =
      made.kind === 'browser' && made.leadsTo !== undefined
        ? templated(made.leadsTo, wanted)
        : undefined;
    for (const piece of wanted)
      if (
        !path.found.has(piece) &&
        !(leadsTo?.found.has(piece) ?? false) &&
        !/^\{[^}]+\}$/.test(piece)
      )
        missing.push(piece);
    return {
      made: {
        ...made,
        path: path.template,
        ...(leadsTo === undefined ? {} : { leadsTo: leadsTo.template }),
      },
      missing,
    };
  }
  if (made.kind === 'command') {
    let cut = made.args.length;
    for (const piece of wanted) {
      const at = made.args.findIndex((arg) => arg.includes(piece));
      if (at === -1) missing.push(piece);
      else cut = Math.min(cut, at);
    }
    return { made: { ...made, args: made.args.slice(0, cut) }, missing };
  }
  // An MCP call is matched by its server and tool alone: no value the
  // attempt sent is kept, so there is nothing to cut.
  return { made, missing };
}

/**
 * Whether a title names a varying piece as a whole word or phrase, any case
 * ("faq" names "the FAQ bot", "test" does not name "the latest answers").
 */
function namesPiece(title: string, piece: string): boolean {
  const wanted = piece.trim();
  if (wanted.length === 0) return false;
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${RegExp.escape(wanted)}($|[^\\p{L}\\p{N}])`,
    'iu',
  ).test(title);
}

/**
 * Whether an event is the step's operation done again: what the step
 * matches, read the way judging reads it (a path's `{…}` segments stand for
 * any value, a command's kept arguments lead).
 */
function repeats(step: StepMade, event: StepMade): boolean {
  if (step.kind === 'request')
    return (
      event.kind === 'request' &&
      event.method === step.method &&
      event.host === step.host &&
      pathMatches(step.path, event.path)
    );
  if (step.kind === 'command')
    return (
      event.kind === 'command' &&
      event.binary === step.binary &&
      step.args.every((arg, index) => event.args[index] === arg)
    );
  if (step.kind === 'mcp_call')
    return (
      event.kind === 'mcp_call' &&
      event.server === step.server &&
      event.tool === step.tool
    );
  return (
    event.kind === 'browser' &&
    event.host === step.host &&
    pathMatches(step.path, event.path) &&
    event.action === step.action
  );
}

/**
 * A path with the pieces only this recording had marked as `{valueN}`: the
 * path segment holding one, or the query value holding one (its parameter
 * kept, so `?view=agent-tools&from={value1}` still names the view).
 */
function templated(
  path: string,
  pieces: readonly string[],
): { template: string; found: ReadonlySet<string> } {
  const at = path.indexOf('?');
  const segments = (at === -1 ? path : path.slice(0, at)).split('/');
  const params = [...new URLSearchParams(at === -1 ? '' : path.slice(at + 1))];
  const found = new Set<string>();
  let n = 0;
  for (const piece of pieces) {
    const index = segments.findIndex((segment) => segment.includes(piece));
    if (index !== -1) {
      n += 1;
      segments[index] = `{value${String(n)}}`;
      found.add(piece);
      continue;
    }
    const param = params.findIndex(([, value]) => value.includes(piece));
    if (param === -1) continue;
    n += 1;
    const [name = ''] = params[param] ?? [];
    params[param] = [name, `{value${String(n)}}`];
    found.add(piece);
  }
  const query = params
    .map(([name, value]) =>
      /^\{value\d+\}$/.test(value)
        ? `${encodeURIComponent(name)}=${value}`
        : new URLSearchParams([[name, value]]).toString(),
    )
    .join('&');
  return {
    template: segments.join('/') + (query.length === 0 ? '' : `?${query}`),
    found,
  };
}

function matchOf(
  made: StepMade,
): WorkflowContent['steps'][number]['alternatives'][number]['match'] {
  switch (made.kind) {
    case 'request':
      return {
        kind: 'request',
        method: made.method,
        host: made.host,
        path: made.path,
      };
    case 'command':
      return { kind: 'command', binary: made.binary, args: [...made.args] };
    case 'mcp_call':
      return { kind: 'mcp_call', server: made.server, tool: made.tool };
    case 'browser':
      return {
        kind: 'browser',
        host: made.host,
        path: made.path,
        action: made.action,
        ...(made.leadsTo === undefined ? {} : { leadsTo: made.leadsTo }),
      };
  }
}

/**
 * The one result's signal, from the event that shows the job done: a
 * request accepted, a command that succeeded, an MCP call that succeeded.
 * A page action, or no event, leaves it to the done judgement.
 */
function signalOf(made: StepMade | undefined) {
  switch (made?.kind) {
    case 'request':
      return {
        kind: 'request' as const,
        method: made.method,
        host: made.host,
        path: made.path,
        status: '2xx' as const,
      };
    case 'command':
      return {
        kind: 'command' as const,
        binary: made.binary,
        args: [...made.args],
      };
    case 'mcp_call':
      return {
        kind: 'mcp_call' as const,
        server: made.server,
        tool: made.tool,
      };
    case 'browser':
    case undefined:
      return {
        kind: 'judge' as const,
        templateId: 'job_done',
        slot: 'outcome',
      };
  }
}

/**
 * Proven only when code reads the written steps done on the very record
 * they were written from: every step reached, and every result decided by
 * a code-read signal that reads done. Anything else stands on the steps
 * seen in the product (grounded).
 */
export function readsDoneByCode(
  record: JudgedRecord,
  content: WorkflowContent,
): boolean {
  const evaluation = evaluateWorkflow(record, content);
  if (!evaluation.steps.every(({ reached }) => reached)) return false;
  const kinds = new Map(
    content.results.flatMap((result) =>
      result.signals.map((signal) => [signal.key, signal.kind] as const),
    ),
  );
  const deciding = evaluation.signals.filter(({ deciding }) => deciding);
  return (
    deciding.length === content.results.length &&
    deciding.every(
      ({ signalKey, verdict }) =>
        verdict === 'done' && kinds.get(signalKey) !== 'judge',
    )
  );
}

/**
 * A done attempt's draft that does not read done by code there keeps its
 * steps, and its result is the done judgement's: a code-read
 * signal that read not done on the very record that did the job would
 * judge every later run falsely.
 */
export function withJudgedResult(content: WorkflowContent): WorkflowContent {
  return writtenWorkflowContent({
    ...content,
    results: content.results.map((result) => ({
      ...result,
      signals: [
        {
          key: `${result.key}a`,
          kind: 'judge',
          templateId: 'job_done',
          slot: 'outcome',
        },
      ],
    })),
  });
}

/** The report's steps as the writer reads them in recording mode, `…`. */
export function reportLines(
  steps: readonly {
    readonly action: string;
    readonly where: string;
    readonly saw: string;
    readonly event: CitedEvent;
  }[],
): string[] {
  return steps.map(
    (step, index) =>
      `R${String(index + 1)} ${oneLine(step.action)} (${oneLine(step.where)}; saw: ${oneLine(step.saw)}; at ${step.event.file} ${String(step.event.seq)})`,
  );
}

/** The writer's one question: recording mode offers `events`, located mode the found steps. */
export function workflowWriterQuestion(
  input: Omit<WorkflowWriterInput, 'events' | 'report'> & {
    readonly events: readonly WriterEvent[];
    readonly report: readonly string[];
  },
  model: string,
): SetupGenerationQuestion {
  const lines = input.events.map((event) => `${event.id} ${event.text}`);
  const { system, user } = workflowWriterMessages({
    ...input,
    events: input.mode === 'recording' ? lines : [],
    report: input.mode === 'recording' ? input.report : lines,
  });
  return {
    model,
    system,
    user,
    schema: z.toJSONSchema(
      workflowWriterAnswerSchema(input.events.map(({ id }) => id)),
    ),
  };
}

/** The reply, built by code into a version, or the problems for the retry. */
export function readWriterReply(
  reply: SetupGenerationReply,
  context: Omit<Parameters<typeof buildFromAnswer>[0], 'answer'>,
): WrittenWorkflow {
  const parsed = readAnswer(reply);
  if (parsed.kind === 'rejected')
    return { kind: 'problems', problems: parsed.reasons };
  const answer = workflowWriterAnswerSchema(
    context.events.map(({ id }) => id),
  ).safeParse(parsed.json);
  if (!answer.success)
    return {
      kind: 'problems',
      problems: answer.error.issues.map(
        (issue) => `${issue.path.join('.') || 'The answer'}: ${issue.message}`,
      ),
    };
  return buildFromAnswer({ ...context, answer: answer.data });
}

/**
 * A docs draft as a version of one surface's workflow: only the steps'
 * alternatives on that surface are kept, and a draft with a step left with
 * none is not written (a docs page's CLI step is not the web app's).
 * Written as version 2, with the job's outcome and `writtenFrom: docs`.
 */
export function docsDraftOnSurface(
  content: WorkflowContentV1,
  pair: {
    readonly surface: SimulationSurface;
    readonly jobText: string;
  },
  outcome: string,
): WorkflowContent | undefined {
  const steps = content.steps.map((step) => ({
    ...step,
    alternatives: step.alternatives.filter(
      ({ surface }) => surface === pair.surface,
    ),
  }));
  if (steps.some(({ alternatives }) => alternatives.length === 0))
    return undefined;
  return writtenWorkflowContent({
    ...content,
    schemaVersion: 2,
    job: { text: pair.jobText, outcome },
    writtenFrom: { kind: 'docs' },
    steps,
  });
}

/** Shared with judging, so the writer and the done judgement say a surface alike. */
export { surfaceWords };
