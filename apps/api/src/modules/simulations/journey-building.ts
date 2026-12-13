import type {
  SimulationJourneyBrowser,
  SimulationJourneyResponse,
  SimulationJourneyStageView,
  SimulationJourneyStep,
  SimulationNetworkRow,
} from '@agentrail/contracts';

import {
  withSessionSearch,
  type SessionWebCall,
} from './codex-session-search.js';
import { withoutQuery } from '@agentrail/contracts/site';

import type { BrowserInput, BrowserPage } from './browser-part.js';
import { withBrowserPages } from './journey-browser-steps.js';
import { networkByStep } from './journey-network.js';
import { surfaceOf, type SiteOwners } from './journey-sites.js';
import { webOf } from './journey-sources.js';
import {
  entriesOf,
  journeySteps,
  placeSteps,
  type StepGroup,
} from './journey-stages.js';
import type { RenderedRow } from './session-rendering.js';

/**
 * A run's journey, assembled from what was read: the rendered rows, what
 * Codex's session file adds and the network record. One mapping over the
 * pure parts, kept apart from the reading so each is legible on its own.
 */

export type Journey = Extract<SimulationJourneyResponse, { attempt: number }>;

export interface JourneyRecord {
  readonly attempt: number;
  readonly promptText: string;
  readonly rows: readonly RenderedRow[];
  readonly damagedLines: readonly number[];
  /** Codex's web calls, from its session file; empty for every other agent. */
  readonly session: ReadonlyMap<string, SessionWebCall>;
  /** Null when the attempt stored no network record. */
  readonly network: {
    readonly rows: readonly SimulationNetworkRow[];
    readonly recorded: string;
  } | null;
  /** What the run's Brand Vault version says is whose; null without one. */
  readonly owners: SiteOwners | null;
  /** Null when the attempt had no browser. */
  readonly browser: JourneyBrowserRecord | null;
}

/** The browser's part as read, with its times as stored, in milliseconds. */
export type JourneyBrowserRecord =
  | {
      readonly video: boolean;
      /** Null without a video, or for one stored without its start time. */
      readonly videoStartedAtMs: number | null;
      readonly pages: readonly BrowserPage[];
      readonly inputs: readonly BrowserInput[];
    }
  | { readonly unavailable: string };

export function buildJourney(record: JourneyRecord): Journey {
  const steps = withBrowserPages(
    withSessionSearch(journeySteps(record.rows), record.session),
    record.browser === null || 'unavailable' in record.browser
      ? null
      : record.browser.pages,
  );
  const { stages, placed } = placeSteps(steps);
  // Keyed by the placed steps, the ones the entries hold.
  const webs = webOf(
    placed.map(({ step }) => step),
    record,
    record.owners,
  );

  const entries = entriesOf(placed);
  const groups = entries.flatMap((entry) => entry.groups);
  const origin = steps[0] === undefined ? 0 : Date.parse(steps[0].at);
  const secondsOf = (at: string) => (Date.parse(at) - origin) / 1000;
  const starts = groups.map((group) => group[0].at);
  const network =
    record.network === null
      ? undefined
      : networkByStep(starts, record.network.rows);

  /** `index`: the step's place among every step shown. */
  const stepOf = (group: StepGroup, index: number): SimulationJourneyStep => {
    const [first] = group;
    const seq = first.seq;
    const lastSeq = Math.max(...group.map((step) => step.seq));
    const failed = first.output?.failed === true;
    const web = webs.get(first) ?? null;
    return {
      seq,
      lastSeq,
      count: group.length,
      startSeconds: secondsOf(first.at),
      action: first.action,
      tool: first.tool,
      input:
        first.action === 'browse' && first.input === first.subject
          ? withoutQuery(first.input)
          : first.input,
      // A browser step is about its page, shown without its query.
      subject:
        first.action === 'browse'
          ? first.subject === null
            ? null
            : withoutQuery(first.subject)
          : subjectOf(group),
      files: filesOf(group),
      check: first.check,
      failed,
      surface: surfaceOf(
        first,
        web?.kind === 'page' ? web : null,
        record.owners,
      ),
      web,
      // No network record: no hosts to show, as `networkRecorded` says.
      network: network?.[index] ?? [],
    };
  };

  const last = groups.at(-1)?.at(-1);
  const end = last === undefined ? 0 : secondsOf(last.at);
  let shown = 0;
  const walked = entries.map((entry, index) => {
    const start = secondsOf(entry.groups[0][0].at);
    const next = entries[index + 1];
    const before = shown;
    shown += entry.groups.length;
    return {
      stage: entry.stage,
      after: entry.after,
      startSeconds: start,
      seconds:
        (next === undefined ? end : secondsOf(next.groups[0][0].at)) - start,
      steps: entry.groups.map((group, at) => stepOf(group, before + at)),
    };
  });

  return {
    attempt: record.attempt,
    steps: groups.length,
    seconds: end,
    stages: stages.map((stage): SimulationJourneyStageView => {
      const mine = walked.filter((entry) => entry.stage === stage);
      return {
        stage,
        state: mine.length > 0 ? 'reached' : 'not_reached',
        seconds: mine.reduce((total, entry) => total + entry.seconds, 0),
        entries: mine.map(({ after, startSeconds, seconds, steps }) => ({
          after,
          startSeconds,
          seconds,
          steps,
        })),
      };
    }),
    networkRecorded: record.network?.recorded ?? null,
    damagedLines: [...record.damagedLines],
    browser: record.browser === null ? null : browserOf(record.browser, origin),
  };
}

/** The browser's part on the journey's clock: seconds from its first step. */
function browserOf(
  browser: JourneyBrowserRecord,
  origin: number,
): SimulationJourneyBrowser {
  if ('unavailable' in browser) return { unavailable: browser.unavailable };
  const seconds = (ms: number) => (ms - origin) / 1000;
  return {
    video: browser.video,
    videoStartSeconds:
      browser.videoStartedAtMs === null
        ? null
        : seconds(browser.videoStartedAtMs),
    pages: browser.pages.map((page) => ({
      seconds: seconds(page.atMs),
      url: withoutQuery(page.url),
      screenshot: page.screenshot,
    })),
    inputs: browser.inputs.map((input) =>
      input.kind === 'click'
        ? {
            seconds: seconds(input.atMs),
            kind: 'click',
            x: input.x,
            y: input.y,
          }
        : {
            seconds: seconds(input.atMs),
            kind: 'type',
            characters: input.characters,
          },
    ),
  };
}

/**
 * What a step shown for several was about: each distinct subject, in order,
 * so two packages read one after the other are both named, not the first
 * standing for both.
 */
function subjectOf(group: StepGroup): string | null {
  const subjects = [...new Set(group.flatMap((step) => step.subject ?? []))];
  return subjects.length === 0 ? null : subjects.join(', ');
}

/** The files a step shown for several opened: each distinct one, in order. */
function filesOf(group: StepGroup): string[] {
  return [...new Set(group.flatMap((step) => step.files))];
}
