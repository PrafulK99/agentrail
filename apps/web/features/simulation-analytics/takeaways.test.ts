import { describe, expect, it } from 'vitest';
import type { SimulationEfficiency } from '@agentrail/contracts';
import { effortHeroView, effortStory, simulationTakeaway } from './takeaways';

type Hero = NonNullable<SimulationEfficiency['effortHero']>;

// Northwind's month: 280 runs, research takes 171 of 195 seconds.
const hero: Hero = {
  dominantPhase: 'research',
  phases: {
    researchSeconds: 171,
    verifySeconds: 17,
    understandSeconds: 7,
    totalSeconds: 195,
    researchShare: 171 / 195,
    verifyShare: 17 / 195,
    understandShare: 7 / 195,
  },
  latestRun: null,
  typicalSucceededSteps: 9,
  failedSteps: 12,
  failedDeltaPercent: 33.3,
  blockedWorkflowCount: 1,
  blockedWorkflowSampleSteps: 3,
  avgCostPerRunUsd: 0.32,
  avgTokensPerRun: 45_800,
  runCount: 280,
};

describe('the Simulations takeaway', () => {
  // Fails if the line stops reading the API's bands (a rate alone decides),
  // says "every" for a share below 100%, or drops the bold weak spot.
  it('reads Northwind’s strengths from the bands and its weak spot in bold', () => {
    expect(
      simulationTakeaway({
        completion: { band: 'strong', rate: 1 },
        headToHead: { band: 'winning', rate: 0.8, lost: 1, neither: 1 },
        organic: { band: 'losing', rate: 0 },
      }),
    ).toEqual({
      lead: 'Agents finish every job and win most head-to-heads',
      emphasis: 'but none pick you unless you’re named.',
      showChoice: true,
    });
    expect(
      simulationTakeaway({
        completion: { band: 'strong', rate: 0.9 },
        headToHead: { band: null, rate: null, lost: 0, neither: 0 },
        organic: { band: null, rate: null },
      })?.lead,
    ).toBe('Agents finish most jobs');
  });

  // Fails if a weak spot with no strength before it keeps its "but", or the
  // Who wins link shows for a weakness that is not unprompted choice.
  it('says a lone weak spot on its own, without the Who wins link', () => {
    expect(
      simulationTakeaway({
        completion: { band: 'losing', rate: 0.2 },
        headToHead: { band: null, rate: null, lost: 0, neither: 0 },
        organic: { band: null, rate: null },
      }),
    ).toEqual({
      lead: null,
      emphasis: 'Many jobs go unfinished.',
      showChoice: false,
    });
  });

  // Fails if a head-to-head record of ties reads as rivals winning: 0 won,
  // 0 lost and 10 neither is a 0% win rate nobody else won.
  it('says ties are ties, and rivals win only when they won more', () => {
    const weakHeadToHead = (lost: number, neither: number) =>
      simulationTakeaway({
        completion: { band: null, rate: null },
        headToHead: { band: 'losing', rate: 0, lost, neither },
        organic: { band: null, rate: null },
      })?.emphasis;
    expect(weakHeadToHead(0, 10)).toBe(
      'Most head-to-heads end with neither product picked.',
    );
    expect(weakHeadToHead(7, 3)).toBe('Rivals win most head-to-heads.');
  });

  // Fails if a page with no band says something anyway.
  it('says nothing when no band says anything', () => {
    expect(
      simulationTakeaway({
        completion: { band: null, rate: 0.5 },
        headToHead: { band: null, rate: null, lost: 0, neither: 0 },
        organic: { band: null, rate: 0.1 },
      }),
    ).toBeNull();
  });
});

describe('the Agent effort hero', () => {
  // Fails if the hero shows before any run is counted or when the API sends
  // no hero (before the phase backfill), instead of leaving the page as is.
  it.each([
    ['no hero', null],
    ['an older API', undefined],
    ['no counted run', { ...hero, runCount: 0 }],
  ])('shows nothing with %s', (_, value) => {
    expect(effortHeroView(value)).toBeNull();
  });

  // Fails if the headline reads a phase other than the API's dominant one,
  // or the phase box keeps showing when no second was timed.
  it('leads with research for Northwind and drops the phases when none were timed', () => {
    const view = effortHeroView(hero);
    expect(view?.dominant).toEqual({
      phase: 'research',
      share: 171 / 195,
      seconds: 171,
    });
    expect(view?.slices?.map((slice) => slice.phase)).toEqual([
      'research',
      'verify',
      'understand',
    ]);
    const untimed = effortHeroView({
      ...hero,
      dominantPhase: null,
      phases: {
        ...hero.phases,
        researchSeconds: 0,
        verifySeconds: 0,
        understandSeconds: 0,
        totalSeconds: 0,
        researchShare: 0,
        verifyShare: 0,
        understandShare: 0,
      },
    });
    expect(untimed?.dominant).toBeNull();
    expect(untimed?.slices).toBeNull();
    expect(untimed?.story).toBe(
      'Good runs finish in about 9 steps. Failed runs take 12, and one workflow never gets done.',
    );
  });

  // Fails if the story names a failed or blocked count the API did not send.
  it('tells only the parts the API measured', () => {
    expect(
      effortStory({
        typicalSucceededSteps: 6.5,
        failedSteps: null,
        blockedWorkflowCount: 2,
      }),
    ).toBe('Good runs finish in about 7 steps. 2 workflows never get done.');
    expect(
      effortStory({
        typicalSucceededSteps: null,
        failedSteps: null,
        blockedWorkflowCount: 0,
      }),
    ).toBe('');
  });
});
