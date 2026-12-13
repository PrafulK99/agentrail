import { describe, expect, it } from 'vitest';

import {
  whatToWrite,
  type NewestAttempt,
  type VersionInUse,
} from '../../../src/modules/workflows/what-to-write.js';

// JobBoard, "apply to a gig" on the API: one row of the table per case.
const at = (iso: string) => new Date(iso);
const attempt = (
  result: NewestAttempt['result'],
  endedAt = '2026-11-21T06:00:00Z',
  notMadeReason: string | null = null,
): NewestAttempt => ({
  id: '01a1fcec-72a7-7000-8000-000000000001',
  result,
  notMadeReason,
  endedAt: at(endedAt),
});
const goal: VersionInUse = {
  basis: 'goal_only',
  stepCount: 0,
  newestAttemptEndedAt: null,
};
const provenAt = (endedAt: string): VersionInUse => ({
  basis: 'proven',
  stepCount: 2,
  newestAttemptEndedAt: at(endedAt),
});

describe('what generation writes for one job on one surface', () => {
  // Fails if someone writes a goal for a surface the attempt said has no
  // way to do the job, or forgets to take the no-steps workflow away.
  it('archives the goal when the surface does not offer the job', () => {
    expect(
      whatToWrite({
        attempt: attempt('not_made', undefined, 'not_offered_here'),
        docsSteps: true,
        inUse: goal,
      }),
    ).toEqual({ kind: 'archive_goal' });
  });

  // Fails if someone waits for an attempt before a workflow exists at all.
  it('writes a goal when no workflow exists, whatever the attempt', () => {
    expect(
      whatToWrite({
        attempt: attempt('done'),
        docsSteps: true,
        inUse: undefined,
      }),
    ).toEqual({ kind: 'goal' });
  });

  // Fails if someone ignores a done attempt, or writes again from the
  // attempt the version in use already stands on.
  it('writes from a done attempt only when it is newer than the version in use’s', () => {
    expect(
      whatToWrite({ attempt: attempt('done'), docsSteps: false, inUse: goal }),
    ).toEqual({
      kind: 'attempt',
      attemptId: '01a1fcec-72a7-7000-8000-000000000001',
      mode: 'recording',
    });
    expect(
      whatToWrite({
        attempt: attempt('done', '2026-11-21T06:00:00Z'),
        docsSteps: false,
        inUse: provenAt('2026-11-21T06:00:00Z'),
      }),
    ).toEqual({ kind: 'nothing' });
  });

  // Fails if someone lets a located attempt replace a proven version.
  it('writes from a located attempt unless the version in use is proven', () => {
    expect(
      whatToWrite({
        attempt: attempt('located'),
        docsSteps: false,
        inUse: goal,
      }),
    ).toMatchObject({ kind: 'attempt', mode: 'located' });
    expect(
      whatToWrite({
        attempt: attempt('located', '2026-11-22T06:00:00Z'),
        docsSteps: false,
        inUse: provenAt('2026-11-21T06:00:00Z'),
      }),
    ).toEqual({ kind: 'nothing' });
  });

  // Fails if someone lets a stopped attempt bring a workflow down, or
  // drafts from the docs over steps that exist.
  it('drafts from the docs only over a version with no steps', () => {
    expect(
      whatToWrite({
        attempt: attempt('stopped'),
        docsSteps: true,
        inUse: goal,
      }),
    ).toEqual({ kind: 'docs' });
    expect(
      whatToWrite({ attempt: null, docsSteps: true, inUse: goal }),
    ).toEqual({ kind: 'docs' });
    expect(
      whatToWrite({
        attempt: attempt('stopped', '2026-11-22T06:00:00Z'),
        docsSteps: true,
        inUse: provenAt('2026-11-21T06:00:00Z'),
      }),
    ).toEqual({ kind: 'nothing' });
    expect(
      whatToWrite({
        attempt: attempt('stopped'),
        docsSteps: false,
        inUse: goal,
      }),
    ).toEqual({ kind: 'nothing' });
  });
});
