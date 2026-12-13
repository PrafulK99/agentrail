import {
  RECORDING_SUMMARY_MAX_SEGMENTS,
  simulationRecordingSummarySchema,
  type SimulationRecordingSummary,
} from '@agentrail/contracts';

import type { Journey } from './journey-building.js';

export type StoredRecordingSummary =
  | { status: 'not_applicable' }
  | ({ status: 'ready' } & SimulationRecordingSummary);

type Segment = SimulationRecordingSummary['segments'][number];

function pageLabel(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  return url.pathname === '/' ? url.host : url.host + url.pathname;
}

export function buildRecordingSummary(
  journey: Journey,
): SimulationRecordingSummary {
  const steps = journey.stages
    .flatMap((stage) => stage.entries.flatMap((entry) => entry.steps))
    .sort(
      (left, right) =>
        left.startSeconds - right.startSeconds || left.seq - right.seq,
    );
  const segments: Segment[] = [];
  const pages = new Set<string>();
  for (const [index, step] of steps.entries()) {
    const page =
      step.action === 'browse' && step.web?.kind === 'page'
        ? pageLabel(step.web.url)
        : undefined;
    if (page !== undefined) pages.add(page);
    const label = page ?? 'Terminal';
    const kind = page === undefined ? 'terminal' : 'browser';
    const durationSeconds = Math.max(
      0,
      (steps[index + 1]?.startSeconds ?? journey.seconds) - step.startSeconds,
    );
    const previous = segments.at(-1);
    if (previous?.label === label && previous.kind === kind) {
      previous.durationSeconds += durationSeconds;
      previous.failed ||= step.failed;
    } else {
      segments.push({
        label,
        kind,
        durationSeconds,
        share: 0,
        failed: step.failed,
      });
    }
  }
  const finalScene = segments.at(-1);
  const endedOn = finalScene?.label ?? 'Terminal';
  if (finalScene === undefined) {
    segments.push({
      label: endedOn,
      kind: 'terminal',
      durationSeconds: 0,
      share: 0,
      failed: false,
    });
  }
  const visible = segments.slice(0, RECORDING_SUMMARY_MAX_SEGMENTS);
  if (
    finalScene !== undefined &&
    segments.length > RECORDING_SUMMARY_MAX_SEGMENTS
  ) {
    const tail = segments.slice(RECORDING_SUMMARY_MAX_SEGMENTS - 1);
    visible[RECORDING_SUMMARY_MAX_SEGMENTS - 1] = {
      ...finalScene,
      label: `${String(tail.length)} scenes · ended on ${endedOn}`,
      durationSeconds: tail.reduce(
        (total, segment) => total + segment.durationSeconds,
        0,
      ),
      failed: tail.some((segment) => segment.failed),
    };
  }
  const total = visible.reduce(
    (seconds, segment) => seconds + segment.durationSeconds,
    0,
  );
  return simulationRecordingSummarySchema.parse({
    pageCount: pages.size,
    endedOn,
    segments: visible.map((segment) => ({
      ...segment,
      share: total === 0 ? 1 / visible.length : segment.durationSeconds / total,
    })),
  });
}
