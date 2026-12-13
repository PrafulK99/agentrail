import { describe, expect, it } from 'vitest';
import {
  activeBrands,
  brandName,
  competitorTakeaway,
  foundToChosenPoints,
  funnelCurvePoints,
  funnelTransition,
  heroFunnelSummary,
  heroHeadline,
  stageDelta,
  steepestDrop,
  type Brand,
  type Comparison,
} from './competitor-scoreboard';

const rate = (count: number, runs: number) => ({
  count,
  runs,
  share: runs === 0 ? null : count / runs,
  interval: null,
});

function brand(fields: Partial<Brand>, discovered: number): Brand {
  return {
    kind: 'competitor',
    key: 'example.com',
    name: 'Example',
    archived: false,
    funnel: {
      discovered: rate(discovered, 10),
      visitedDocs: rate(0, 0),
      mentioned: rate(0, 10),
      usedInCode: rate(0, 0),
      chosen: rate(0, 10),
    },
    chosenShare: [],
    discoveredShare: [],
    largestDrop: null,
    ...fields,
  };
}

describe('activeBrands', () => {
  const mailer = brand(
    { kind: 'workspace_product', key: 'mailer.example.com', name: 'Mailer' },
    0,
  );
  const postbox = brand({ key: 'postbox.test', name: 'PostBox' }, 4);
  const mailgun = brand({ key: 'mailgun.test', name: 'Mailgun' }, 0);

  // Fails if competitors no run reached fill the funnel by default, or if
  // Mailer's own row is hidden for having no activity.
  it('hides competitors with no activity but always keeps Mailer', () => {
    expect(activeBrands([mailer, postbox, mailgun], false)).toEqual({
      shown: [mailer, postbox],
      hidden: 1,
    });
    expect(activeBrands([mailer, postbox, mailgun], true).shown).toEqual([
      mailer,
      postbox,
      mailgun,
    ]);
  });

  // Fails if an archived competitor with no stored name shows a placeholder
  // instead of what identifies it.
  it('names a brand by its key when it never had a name', () => {
    expect(
      brandName(
        brand({ name: null, key: 'scope.example.com', archived: true }, 1),
      ),
    ).toBe('scope.example.com');
  });
});

describe('competitorTakeaway', () => {
  // Mailer over 100 runs: found 40, read docs 30, mentioned 25, used in
  // code 5, chosen 4. Three competitors added up, each counted over the same
  // 100 runs: chosen 2 times of 300.
  const mailer = brand(
    {
      kind: 'workspace_product',
      key: 'mailer.example.com',
      name: 'Mailer',
      funnel: {
        discovered: rate(40, 100),
        visitedDocs: rate(30, 100),
        mentioned: rate(25, 100),
        usedInCode: rate(5, 100),
        chosen: rate(4, 100),
      },
    },
    40,
  );
  const rivals: Comparison['rivals'] = {
    discovered: rate(10, 100),
    visitedDocs: rate(3, 100),
    mentioned: rate(8, 100),
    usedInCode: rate(1, 100),
    chosen: rate(2, 300),
  };

  // Fails if the ratio divides shares (6.0×, scaled by how many competitors
  // are tracked) instead of the times each was chosen, the drop is measured
  // between stages that are not next to each other, or a rise counts as one.
  it('compares Mailer’s choices with every rival and names its steepest drop', () => {
    expect(steepestDrop([mailer])).toEqual({
      from: 'mentioned',
      to: 'usedInCode',
      points: 20,
    });
    const rising = brand(
      {
        kind: 'workspace_product',
        key: 'mailer.example.com',
        name: 'Mailer',
        funnel: {
          discovered: rate(10, 100),
          visitedDocs: rate(5, 100),
          mentioned: rate(40, 100),
          usedInCode: rate(38, 100),
          chosen: rate(37, 100),
        },
      },
      10,
    );
    expect(steepestDrop([rising])).toEqual({
      from: 'discovered',
      to: 'visitedDocs',
      points: 5,
    });
    expect(competitorTakeaway({ brands: [mailer], rivals })).toEqual({
      lead: 'Agents choose you 2.0× more often than competitors',
      emphasis:
        'but most drop off between being mentioned and being used in code.',
    });
  });

  // Fails if rivals chosen more often than Mailer still reads as Mailer
  // winning, or a period no stage loses share in invents a drop.
  it('says when rivals are chosen more and leaves out a drop that is not there', () => {
    const flat = brand(
      {
        kind: 'workspace_product',
        key: 'mailer.example.com',
        name: 'Mailer',
        funnel: {
          discovered: rate(1, 100),
          visitedDocs: rate(1, 100),
          mentioned: rate(1, 100),
          usedInCode: rate(1, 100),
          chosen: rate(1, 100),
        },
      },
      1,
    );
    expect(
      competitorTakeaway({
        brands: [flat],
        rivals: { ...rivals, chosen: rate(4, 300) },
      }),
    ).toEqual({
      lead: 'Agents choose competitors 4.0× more often than you',
      emphasis: null,
    });
    // Fails if a tie, or a near tie that rounds to 1.0× (25 against 24),
    // reads as a win ("1.0× more often").
    expect(
      competitorTakeaway({
        brands: [flat],
        rivals: { ...rivals, chosen: rate(1, 300) },
      })?.lead,
    ).toBe('Agents choose you about as often as competitors');
    const close = {
      ...flat,
      funnel: { ...flat.funnel, chosen: rate(25, 100) },
    };
    expect(
      competitorTakeaway({
        brands: [close],
        rivals: { ...rivals, chosen: rate(24, 300) },
      })?.lead,
    ).toBe('Agents choose you about as often as competitors');
  });
});

describe('found → chosen', () => {
  // Discovery and the final choice are counted apart: Mailer found in 1 of
  // 10 runs, chosen in 2 of 10.
  const funnel = {
    discovered: { count: 1, runs: 10 },
    chosen: { count: 2, runs: 10 },
  };

  // Fails if Found → chosen goes back to choices over discoveries (a 200%
  // "conversion"), or the headline says every find became a choice.
  it('compares Mailer’s stages in points, never as a conversion', () => {
    expect(foundToChosenPoints(funnel)).toBeCloseTo(10);
    expect(heroHeadline(funnel)).toEqual({
      kind: 'counts',
      found: 1,
      chosen: 2,
    });
    expect(
      heroHeadline({ discovered: { count: 2 }, chosen: { count: 2 } }).kind,
    ).toBe('counts');
    expect(
      heroHeadline({ discovered: { count: 142 }, chosen: { count: 20 } }).kind,
    ).toBe('fewer');
    expect(
      foundToChosenPoints({ ...funnel, chosen: { count: 0, runs: 0 } }),
    ).toBeNull();
  });
});

describe('funnelTransition', () => {
  // Fails if divide-by-zero produces Infinity/NaN, or a later stage higher
  // than an earlier one prints a negative drop above 100% instead of a +%.
  it('computes bounded drops, hides zero-base transitions, and marks gains with +%', () => {
    expect(funnelTransition(142, 84)).toEqual({ kind: 'drop', text: '−41%' });
    expect(funnelTransition(84, 20)).toEqual({ kind: 'drop', text: '−76%' });
    expect(funnelTransition(0, 12)).toBeNull();
    expect(funnelTransition(10, 25)).toEqual({ kind: 'gain', text: '+150%' });
    expect(funnelTransition(10, 10)).toEqual({ kind: 'flat', text: '0%' });
  });
});

describe('stageDelta', () => {
  // Fails if Mentioned switches to a multiplier or Discovered / Used in code
  // drop their multiplier when rival share is positive and you lead.
  it('uses percentage points for Mentioned and multipliers for Discovered and Used in code', () => {
    expect(stageDelta('discovered', 0.431, 0.052)).toEqual({
      text: '8.3× competitors',
      tone: 'positive',
    });
    expect(stageDelta('mentioned', 0.252, 0.139)).toEqual({
      text: '+11.3 pts',
      tone: 'positive',
    });
    expect(stageDelta('usedInCode', 0.088, 0.01)).toEqual({
      text: '8.8× competitors',
      tone: 'positive',
    });
    expect(stageDelta('discovered', 0.2, 0)).toEqual({
      text: '+20.0 pts',
      tone: 'positive',
    });
    expect(stageDelta('discovered', 0.1, 0.2)).toEqual({
      text: '−10.0 pts',
      tone: 'negative',
    });
  });
});

describe('heroFunnelSummary', () => {
  // Fails if the screen-reader summary drops stage-pair transition deltas or
  // invents a delta from zero.
  it('combines stage counts and bounded transition deltas into one summary', () => {
    expect(heroFunnelSummary(142, 84, 20)).toBe(
      'Found 142, Mentioned 84 (−41% from Found), Chosen 20 (−76% from Mentioned)',
    );
    expect(heroFunnelSummary(0, 12, 0)).toBe(
      'Found 0, Mentioned 12, Chosen 0 (−100% from Mentioned)',
    );
  });
});

// Fails if someone scales each competitor's curve to its own peak again: a
// brand found and chosen 0% of the time, mentioned in 2% of runs, then drew
// a full-height spike beside brands with real shares.
it('draws every competitor curve on one 0–100% scale', () => {
  const quiet = brand({}, 0).funnel;
  const ys = funnelCurvePoints({ ...quiet, mentioned: rate(1, 50) }).map(
    (point) => point.y,
  );
  const full = funnelCurvePoints({ ...quiet, discovered: rate(10, 10) });
  const baseline = Math.max(...ys);
  const top = full[0]?.y ?? baseline;
  // 2% of the height from the baseline to the top of the scale.
  expect(baseline - Math.min(...ys)).toBeCloseTo((baseline - top) * 0.02);
});
