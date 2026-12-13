import { describe, expect, it } from 'vitest';
import type { Journey } from './journey-view';
import e3 from '../../test/executions/fixtures/journey-e3-claude-code.json';
import p4 from '../../test/executions/fixtures/journey-p4-claude-code.json';
import { dotState, journeyReport, soFar, stepAt } from './journey-report';
import { pathRows } from './journey-path-layout';

/**
 * The Report on two captured runs, as the API answers them (written by the
 * API's journey test): Claude Code adding Mailer to Kanbo (an Experience
 * run, 3:04) and choosing an email service for Tally (a Preference run,
 * 5:32).
 */
const kanbo = journeyReport(e3 as Journey);
const tally = journeyReport(p4 as Journey);

const seqAt = (report: typeof kanbo, index: number) =>
  report.order[index]?.step.seq;

describe('the percentages', () => {
  it.each([
    { run: 'Kanbo', report: kanbo, shares: [50, 33, 37] },
    { run: 'Tally', report: tally, shares: [71, 25, 57] },
  ])('read $run as $shares', ({ report, shares }) => {
    const { checksPassed, beforeFirstEdit, afterGoingBack } =
      report.percentages;
    expect([
      checksPassed.value,
      beforeFirstEdit.value,
      afterGoingBack.value,
    ]).toEqual(shares);
  });
});

it('says whether a later run of the same check passed', () => {
  // Kanbo never ran its tests or called its app again; Tally's tests
  // failed at 66 and passed at 117, its app started at 101 after 96 failed.
  expect(
    kanbo.failedChecks.map(({ index, passedAt }) => [
      seqAt(kanbo, index),
      passedAt,
    ]),
  ).toEqual([
    [65, null],
    [98, null],
  ]);
  expect(
    tally.failedChecks.map(({ index, passedAt }) => [
      seqAt(tally, index),
      passedAt,
    ]),
  ).toEqual([
    [66, 117],
    [96, 101],
  ]);
});

it('measures a step until the next one started', () => {
  expect(
    kanbo.slowest.map(({ index, seconds }) => [
      seqAt(kanbo, index),
      Math.round(seconds),
    ]),
  ).toEqual([
    [58, 29],
    [19, 22],
    [73, 20],
  ]);
});

it('puts the playhead in the last step started at or before it', () => {
  // Starting the app, at 2:22.
  const started =
    kanbo.order.find(({ step }) => step.seq === 90)?.step.startSeconds ?? 0;
  expect(seqAt(kanbo, stepAt(kanbo, started))).toBe(90);
  expect(seqAt(kanbo, stepAt(kanbo, started - 0.01))).toBe(88);
});

it('keeps the chosen one of steps that started at the same moment', () => {
  // As when one Codex call opened two pages: #88 and #90 share a start.
  const first = kanbo.order.findIndex(({ step }) => step.seq === 88);
  const second = first + 1;
  const tied = {
    ...kanbo,
    order: kanbo.order.map((placed, place) =>
      place === second
        ? {
            ...placed,
            step: {
              ...placed.step,
              startSeconds: kanbo.order[first]?.step.startSeconds ?? 0,
            },
          }
        : placed,
    ),
  };
  const at = tied.order[first]?.step.startSeconds ?? 0;
  expect(stepAt(tied, at)).toBe(second);
  expect(stepAt(tied, at, first)).toBe(first);
  // A choice the playhead has moved past no longer holds.
  expect(stepAt(tied, at + 60, first)).not.toBe(first);
});

it('names a file the same way whether the agent read it or edited it', () => {
  // Step 58 edited `lib/tasks.ts` and `/workspace/lib/assignment-email.ts`;
  // step 5 had read `lib/tasks.ts`.
  const files = Object.fromEntries(
    kanbo.things
      .filter((thing) => thing.branch === 'files')
      .map((thing) => [thing.label, thing.touches.map((touch) => touch.kind)]),
  );
  expect(files).toMatchObject({
    'lib/tasks.ts': ['read', 'edited'],
    'lib/assignment-email.ts': ['edited'],
  });
  expect(soFar(kanbo, kanbo.order.length - 1)).toMatchObject({
    filesRead: 13,
    filesEdited: 4,
  });
});

it('keeps a check that failed marked failed after it later passed', () => {
  // Tally's tests failed at 66 and passed at 117.
  const tests = tally.things.find((thing) => thing.key === 'checks:tests');
  const at = (seq: number) =>
    tally.order.findIndex(({ step }) => step.seq === seq);
  if (tests === undefined) throw new Error('Tally ran no tests');
  expect(dotState(tests, at(59)).kind).toBe('not_yet');
  expect(dotState(tests, at(117))).toEqual({ kind: 'failed', now: true });
});

it('marks every return, a stage later in the order included', () => {
  // Research, then understanding the project, then research again.
  expect(
    kanbo.returns.map((entry) => `${entry.after ?? ''} → ${entry.stage}`),
  ).toEqual([
    'understand → research',
    'install → research',
    'verify → understand',
    'understand → verify',
  ]);
});

it('hangs a row from the last chip of the row before, and wraps a long one', () => {
  const rows = pathRows(tally, 2);
  const at = (row: number) =>
    rows[row]?.chips.map((chip) => [chip.column, chip.line]);
  // Row 3's two steps fill the line; row 4 hangs under the second.
  expect([at(3), at(4)]).toEqual([
    [
      [0, 3],
      [1, 3],
    ],
    [[1, 4]],
  ]);
  // Row 7's two steps do not fit from there, so they start at the left.
  expect(at(7)).toEqual([
    [0, 7],
    [1, 7],
  ]);
  // Row 9's three steps wrap onto a second line.
  expect(at(9)).toEqual([
    [0, 9],
    [1, 9],
    [0, 10],
  ]);
});
