import {
  surfaceForHost,
  type BrandVaultSnapshot,
  type SimulationSurface,
} from '@agentrail/contracts';
import { htmlVisiblePreview } from '../../domain/plain-text.js';
import { normalizeWhitespace } from '../../domain/text-normalize.js';

import { surfacesOf, type SurfaceOwner } from './surfaces.js';
import type {
  JudgedRecord,
  PageShown,
  RecordStep,
} from './workflow-evaluation.js';

/**
 * The product's own answers in a run's record, as numbered lines a model
 * reads: the done judgement's events, and the line
 * format the workflow writer shows its events in, so both see one event the
 * same way. Pure.
 */

/** A response body or a command's output is cut to this many characters. */
export const EVENT_OUTPUT_CHARS = 300;

/**
 * What the record says came of an event: a request answered 2xx or 3xx, a
 * command, call or page action its tool reported succeeded; a request
 * answered 4xx or 5xx, or a reported failure; or nothing recorded (no
 * response, a command whose own result a chain hides).
 */
export type EventResult = 'succeeded' | 'failed' | 'unknown';

export interface JudgedEvent {
  /** The record step it is, the `seq` a signal result cites. */
  readonly seq: number;
  readonly text: string;
  readonly result: EventResult;
  /**
   * Whose surface the step touched, as `surfacesOf` read it: always the
   * workspace's here, and checked again on the cited event, so a change to
   * the list cannot let another product's answer show the job done.
   */
  readonly owner: SurfaceOwner;
  readonly surface?: SimulationSurface;
  readonly diyEvidence?: boolean;
}

/**
 * The record's steps that are the product's own, in order: a step whose
 * surface belongs to the workspace (its company or a product, never a
 * competitor's, never nobody's), as `ownSteps` counts a run's experience.
 * Left out: an install (getting access, never the job), a page's own fetch
 * of a script, style or image, and a browser's preflight. A record holds
 * only the agent's phase (`recordFromParts`), so nothing before the agent
 * started is here.
 */
export function judgedEvents(
  record: JudgedRecord,
  snapshot: BrandVaultSnapshot,
  includeOtherRoutes = false,
  eligibleStep: (step: RecordStep) => boolean = () => true,
): JudgedEvent[] {
  const surfaces = surfacesOf(record.steps, snapshot);
  const steps = record.steps.flatMap((step, index): JudgedEvent[] =>
    eligibleStep(step)
      ? stepToJudgedEvent(step, surfaces[index], includeOtherRoutes)
      : [],
  );
  // Each page the browser itself showed on one of the workspace's hosts:
  // what a page showed is how a page's job is seen done (a list read, a
  // confirmation shown), where its load's own answer is only the start of
  // its HTML.
  const pages = record.pagesShown.flatMap((page): JudgedEvent[] => {
    const url = URL.canParse(page.url) ? new URL(page.url) : undefined;
    if (url === undefined) return [];
    const kind = surfaceForHost(snapshot, url.hostname, url.pathname)?.owner
      .kind;
    if (kind !== 'company' && kind !== 'product') return [];
    return [
      {
        seq: page.seq,
        text: pageLine(page, url),
        result: 'succeeded',
        owner: { kind: 'workspace' },
      },
    ];
  });
  // In the record's order; a page at a step's own seq follows that step.
  return [...steps, ...pages].sort((a, b) => a.seq - b.seq);
}

function isDiyCommand(
  step: RecordStep,
  owner: JudgedEvent['owner'],
  includeOtherRoutes: boolean,
): boolean {
  return (
    includeOtherRoutes &&
    owner === null &&
    step.kind === 'command' &&
    /^(?:\.\/|node$|python3?$|go$|cargo$)/.test(step.binary)
  );
}

function isIgnoredRequest(step: RecordStep): boolean {
  if (step.kind !== 'request') return false;
  const method = step.method.toUpperCase();
  return (
    method === 'OPTIONS' ||
    method === 'HEAD' ||
    (step.browser === 'subresource' && method === 'GET')
  );
}

function stepToJudgedEvent(
  step: RecordStep,
  surface: ReturnType<typeof surfacesOf>[number] | undefined,
  includeOtherRoutes: boolean,
): JudgedEvent[] {
  const owner = surface?.owner ?? null;
  const diyEvidence = isDiyCommand(step, owner, includeOtherRoutes);
  const owned =
    owner?.kind === 'workspace' ||
    (includeOtherRoutes && owner?.kind === 'competitor') ||
    diyEvidence;
  if (!owned || step.kind === 'package_install' || isIgnoredRequest(step))
    return [];
  return [
    {
      seq: step.seq,
      text: includeOtherRoutes
        ? `${owner?.kind ?? 'local'} ${surface?.surface ?? 'command'}: ${eventLine(step)}`
        : eventLine(step),
      result: resultOf(step),
      owner,
      ...(surface === undefined ? {} : { surface: surface.surface }),
      ...(diyEvidence ? { diyEvidence } : {}),
    },
  ];
}

/**
 * A page as a line: `page host/path "title" -> shown <what it showed>`,
 * whole. The address is its host and path, as every other line's: a query
 * can hold a token (`/verify?token=…`) and a cited line is stored.
 */
function pageLine(page: PageShown, url: URL): string {
  const title = page.title === null ? '' : ` "${oneLine(page.title)}"`;
  const shown = oneLine(page.text);
  return `page ${url.hostname}${url.pathname}${title} -> shown${shown === '' ? '' : ` ${shown}`}`;
}

export function resultOf(step: RecordStep): EventResult {
  if (step.kind === 'request') {
    if (step.mcp?.failed === true) return 'failed';
    if (step.status === null) return 'unknown';
    return step.status >= 200 && step.status < 400 ? 'succeeded' : 'failed';
  }
  if (step.succeeded === null) return 'unknown';
  return step.succeeded ? 'succeeded' : 'failed';
}

/**
 * One event as a line: `request POST host/path -> 201 <start of the
 * answer>`, `command bin args -> succeeded <end of the output>`, `mcp
 * server.tool -> succeeded`, `browser host/path "control" -> succeeded`.
 */
export function eventLine(step: RecordStep): string {
  const result = (succeeded: boolean | null) =>
    succeeded === null ? 'no answer' : succeeded ? 'succeeded' : 'failed';
  switch (step.kind) {
    case 'request':
      return `request ${step.method.toUpperCase()} ${step.host}${step.path} -> ${
        step.status === null ? 'no response' : String(step.status)
      }${step.output === null ? '' : ` ${htmlVisiblePreview(step.output, EVENT_OUTPUT_CHARS)}`}`;
    case 'command':
      return `command ${[step.binary, ...step.args].join(' ')} -> ${result(step.succeeded)}${
        step.output === null
          ? ''
          : ` ${oneLine(step.output).slice(-EVENT_OUTPUT_CHARS)}`
      }`;
    case 'mcp_call':
      return `mcp ${step.server}.${step.tool} -> ${result(step.succeeded)}`;
    case 'browser':
      return `browser ${step.host}${step.path} "${step.action}" -> ${result(step.succeeded)}`;
    case 'package_install':
      return `install ${step.registry} ${step.package}`;
  }
}

/** Text on one line: every run of whitespace a single space. */
export function oneLine(text: string): string {
  return normalizeWhitespace(text);
}

/** A surface in a person's words, as the done judgement and the workflow writer say it. */
const SURFACE_WORDS: Partial<Record<SimulationSurface, string>> = {
  api: 'the API',
  cli: 'the command line',
  mcp_server: 'the MCP server',
  web_app: 'the web app',
  sign_up: 'the sign-up page',
};

/** "any way" for a workflow that names no surface. */
export function surfaceWords(surface: SimulationSurface | null): string {
  if (surface === null) return 'any way';
  return SURFACE_WORDS[surface] ?? `the ${surface.replace(/_/g, ' ')}`;
}

/** Alternate completion needs a successful workspace response or a shown page. */
export function alternateRouteEvents(
  record: JudgedRecord,
  snapshot: BrandVaultSnapshot,
): JudgedEvent[] {
  return judgedEvents(
    record,
    snapshot,
    true,
    (step) =>
      step.kind === 'request' &&
      step.status !== null &&
      step.status >= 200 &&
      step.status < 300,
  ).filter(
    (event) =>
      event.owner?.kind === 'workspace' && event.result === 'succeeded',
  );
}

const CUSTOM_CRITERIA_HEAD_EVENTS = 40;
const CUSTOM_CRITERIA_TAIL_EVENTS = 120;
const CUSTOM_CRITERIA_MAX_EVENTS =
  CUSTOM_CRITERIA_HEAD_EVENTS + CUSTOM_CRITERIA_TAIL_EVENTS;

/**
 * Bounded event timeline for scenario-level judge instructions (workflow or
 * standalone): keeps all non-noise record steps plus workspace pages shown,
 * retaining both early setup steps and final execution steps when long.
 */
export function customCriteriaEvents(
  record: JudgedRecord,
  snapshot: BrandVaultSnapshot,
): JudgedEvent[] {
  const surfaces = surfacesOf(record.steps, snapshot);
  const steps = record.steps.flatMap((step, index): JudgedEvent[] => {
    if (isIgnoredRequest(step)) return [];
    const surface = surfaces[index];
    const owner = surface?.owner ?? null;
    return [
      {
        seq: step.seq,
        text: `${owner?.kind ?? 'local'} ${surface?.surface ?? step.kind}: ${eventLine(step)}`,
        result: resultOf(step),
        owner,
        ...(surface === undefined ? {} : { surface: surface.surface }),
      },
    ];
  });
  const pages = record.pagesShown.flatMap((page): JudgedEvent[] => {
    const url = URL.canParse(page.url) ? new URL(page.url) : undefined;
    if (url === undefined) return [];
    const kind = surfaceForHost(snapshot, url.hostname, url.pathname)?.owner
      .kind;
    if (kind !== 'company' && kind !== 'product') return [];
    return [
      {
        seq: page.seq,
        text: `workspace web_app: ${pageLine(page, url)}`,
        result: 'succeeded',
        owner: { kind: 'workspace' },
        surface: 'web_app',
      },
    ];
  });
  const all = [...steps, ...pages].sort((a, b) => a.seq - b.seq);
  if (all.length <= CUSTOM_CRITERIA_MAX_EVENTS) return all;
  return [
    ...all.slice(0, CUSTOM_CRITERIA_HEAD_EVENTS),
    ...all.slice(-CUSTOM_CRITERIA_TAIL_EVENTS),
  ];
}
