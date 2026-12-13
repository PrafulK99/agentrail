import type { SimulationJourneyStep } from '@agentrail/contracts';
import { expect, it } from 'vitest';

import { buildRecordingSummary } from '../../src/modules/simulations/recording-summary.js';

function northwindStep(
  seq: number,
  startSeconds: number,
  url?: string,
  failed = false,
): SimulationJourneyStep {
  return {
    seq,
    lastSeq: seq,
    count: 1,
    startSeconds,
    action: url === undefined ? 'command' : 'browse',
    tool: url === undefined ? 'exec_command' : 'browser_click',
    input: '',
    subject: null,
    files: [],
    check: null,
    failed,
    surface: url === undefined ? 'computer' : 'website',
    web:
      url === undefined
        ? null
        : { kind: 'page', url, found: 'typed', site: null },
    network: [],
  };
}

function summarize(steps: SimulationJourneyStep[], seconds: number) {
  return buildRecordingSummary({
    attempt: 1,
    steps: steps.length,
    seconds,
    stages: [
      {
        stage: 'verify',
        state: 'reached',
        seconds,
        entries: [{ after: null, startSeconds: 0, seconds, steps }],
      },
    ],
    networkRecorded: null,
    damagedLines: [],
    browser: { video: true, videoStartSeconds: 0, pages: [], inputs: [] },
  });
}

// Fails if consecutive actions on the same page are shown as separate scenes.
it('combines consecutive Northwind page actions and keeps elapsed time and failures', () => {
  const steps = [
    northwindStep(1, 0, 'https://northwind.example.com/domains?view=setup'),
    northwindStep(2, 2, 'https://northwind.example.com/domains#verify', true),
    northwindStep(3, 6),
    northwindStep(4, 7),
  ];
  const result = summarize(steps, 8);
  expect(result).toEqual({
    pageCount: 1,
    endedOn: 'Terminal',
    segments: [
      {
        label: 'northwind.example.com/domains',
        kind: 'browser',
        durationSeconds: 6,
        share: 0.75,
        failed: true,
      },
      {
        label: 'Terminal',
        kind: 'terminal',
        durationSeconds: 2,
        share: 0.25,
        failed: false,
      },
    ],
  });
});

// Fails if the capped timeline keeps the final scene's duration instead of summing the tail.
it('folds all three excess Northwind scenes into the last timeline segment', () => {
  const steps = Array.from({ length: 14 }, (_, index) =>
    northwindStep(
      index + 1,
      index * 2,
      `https://northwind.example.com/${String(index + 1)}`,
      index === 12,
    ),
  );
  const summary = summarize(steps, 28);
  expect(summary.pageCount).toBe(14);
  expect(summary.segments).toHaveLength(12);
  expect(summary.segments.at(-1)).toEqual({
    label: '3 scenes · ended on northwind.example.com/14',
    kind: 'browser',
    durationSeconds: 6,
    share: 6 / 28,
    failed: true,
  });
});
