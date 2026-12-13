import { describe, expect, it } from 'vitest';

import type { SimulationProxyRule } from '@agentrail/contracts';

import {
  servedEditOf,
  workOutTestResult,
  type TestRun,
} from '../../src/domain/test-result.js';

// Northwind Runners (fictional), labelled example: Claude Code and Codex.
const cc = '01900000-0000-7000-8000-0000000000c1';
const codex = '01900000-0000-7000-8000-0000000000c2';
const ask = '01900000-0000-7000-8000-0000000000a1';
const plan = {
  asks: [ask],
  pairs: [cc, codex],
  problemPairs: [cc, codex],
  runsPerSide: 6,
};

let n = 0;
function run(
  agentModelId: string,
  side: 'a' | 'b',
  overrides: Partial<TestRun> = {},
): TestRun {
  n += 1;
  return {
    id: `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
    agentModelId,
    scenarioVersionId: ask,
    side,
    state: 'ended',
    ending: 'finished',
    judging: 'judged',
    servedEdit: true,
    done: false,
    steps: null,
    tokens: null,
    ...overrides,
  };
}
const many = (count: number, make: () => TestRun) =>
  Array.from({ length: count }, make);

describe('a test result', () => {
  it('counts only runs that reached an edited address, on both sides', () => {
    const runs = [
      // A: 6 runs reached, 5 done; 6 more never reached the page.
      ...many(5, () => run(cc, 'a', { done: true })),
      run(cc, 'a'),
      ...many(6, () => run(cc, 'a', { servedEdit: null })),
      // B: 6 reached, all done.
      ...many(6, () => run(cc, 'b', { done: true })),
    ];
    const { result } = workOutTestResult({
      plan: { ...plan, pairs: [cc], problemPairs: [cc] },
      twoSided: true,
      countsBySide: false,
      runs,
    });
    const pair = result.pairs[0];
    expect(pair?.reached).toEqual({ a: 6, b: 6 });
    expect(pair?.judged).toEqual({ a: 12, b: 6 });
    // 5 of 6 against 6 of 6 is inside noise; against all 12 A runs it would
    // read as helped.
    expect(pair?.result).toBe('no_clear_change');
  });

  it('is helped overall only when every tested pair that had the problem helped', () => {
    const helped = (pair: string) => [
      ...many(6, () => run(pair, 'a')),
      ...many(6, () => run(pair, 'b', { done: true })),
    ];
    const unchanged = (pair: string) => [
      ...many(6, () => run(pair, 'a')),
      ...many(6, () => run(pair, 'b')),
    ];
    expect(
      workOutTestResult({
        plan,
        twoSided: true,
        countsBySide: false,
        runs: [...helped(cc), ...helped(codex)],
      }).result.overall,
    ).toBe('helped');
    expect(
      workOutTestResult({
        plan,
        twoSided: true,
        countsBySide: false,
        runs: [...helped(cc), ...unchanged(codex)],
      }).result.overall,
    ).toBe('no_clear_change');
  });

  it('says too few reached, then measured after you ship, never no clear change', () => {
    const runs = [
      ...many(6, () => run(cc, 'a', { done: true })),
      ...many(6, () => run(cc, 'b')),
      // Codex: 2 and 1 runs reached the page; the rest read it on OpenAI's side.
      ...many(2, () => run(codex, 'a')),
      ...many(4, () => run(codex, 'a', { servedEdit: null })),
      run(codex, 'b', { done: true }),
      ...many(5, () => run(codex, 'b', { servedEdit: null })),
    ];
    const { result } = workOutTestResult({
      plan: { ...plan, problemPairs: [codex] },
      twoSided: true,
      countsBySide: false,
      runs,
    });
    expect(result.pairs.map((pair) => pair.result)).toEqual([
      'worse',
      'too_few_reached',
    ]);
    expect(result.worsePairs).toEqual([cc]);
    expect(result.overall).toBe('worse');
  });

  it('is fix not seen when no B run received the edit', () => {
    const runs = [
      ...many(6, () => run(cc, 'a')),
      ...many(6, () => run(cc, 'b', { servedEdit: false })),
    ];
    const { result, settled } = workOutTestResult({
      plan: { ...plan, pairs: [cc], problemPairs: [cc] },
      twoSided: true,
      countsBySide: false,
      runs,
    });
    expect(result.pairs[0]?.result).toBe('fix_not_seen');
    expect(result.pairs[0]?.didNotApply).toEqual({ a: 0, b: 6 });
    expect(settled).toBe(true);
  });

  // Fails if someone calls a pair whose B runs never asked for the page "fix
  // not seen": the product doc's Cursor, reading pages on Cursor's servers,
  // is measured after you ship.
  it('says too few reached when no B run asked for the edited page', () => {
    const runs = [
      ...many(6, () => run(cc, 'a', { servedEdit: null })),
      ...many(6, () => run(cc, 'b', { servedEdit: null })),
    ];
    const { result } = workOutTestResult({
      plan: { ...plan, pairs: [cc], problemPairs: [cc] },
      twoSided: true,
      countsBySide: false,
      runs,
    });
    expect(result.pairs[0]?.result).toBe('too_few_reached');
    expect(result.overall).toBe('measured_after_shipping');
  });

  it('leaves out runs that ended on our side, and waits for the rest', () => {
    const runs = [
      ...many(6, () => run(cc, 'a', { ending: 'interrupted', judging: null })),
      ...many(6, () => run(cc, 'b', { ending: 'interrupted', judging: null })),
      run(codex, 'a', { state: 'running', ending: null, judging: null }),
    ];
    const { result, settled } = workOutTestResult({
      plan,
      twoSided: true,
      countsBySide: false,
      runs,
    });
    expect(result.pairs.map((pair) => pair.result)).toEqual([
      'not_tested',
      'pending',
    ]);
    // Fails if a test with nothing tested states an overall result: found in
    // the local end-to-end run, where a credit refusal ended every run and
    // the badge read "Test: no clear change".
    expect(result.overall).toBeNull();
    expect(settled).toBe(false);
  });
});

describe("a PR check's test", () => {
  // Mailer, mailer-node #1193: one check-file entry, verify-a-sending-domain
  // on Claude Code (here the Codex pair), 2 runs on the PR build first.
  const entryAsk = '01900000-0000-7000-8000-0000000000b1';
  const prPlan = {
    asks: [entryAsk],
    pairs: [codex],
    problemPairs: [],
    runsPerSide: 2,
  };

  // Fails if someone keeps PR checks reading `finish`, or drops the counted
  // runs when the verdict hides it: with no base run yet the pair is too few
  // reached and `finish` is null, but the check must still see 1 of 2 done
  // to decide whether to add base runs (HLD 3.5).
  it("carries each side's counted and done runs when the verdict hides them", () => {
    const done = run(codex, 'b', { scenarioVersionId: entryAsk, done: true });
    const failed = run(codex, 'b', {
      scenarioVersionId: entryAsk,
      done: false,
    });
    const unreached = run(codex, 'b', {
      scenarioVersionId: entryAsk,
      done: true,
      servedEdit: null,
    });
    const { result } = workOutTestResult({
      plan: prPlan,
      twoSided: true,
      countsBySide: true,
      runs: [done, failed, unreached],
    });
    const pair = result.pairs[0];
    expect(pair?.finish).toBeNull();
    expect(pair?.counted).toEqual({
      a: { runIds: [], doneRunIds: [] },
      b: { runIds: [done.id, failed.id], doneRunIds: [done.id] },
    });
  });

  // Fails if someone leaves cancelled runs pending: a superseded check's
  // test would never end, and its result would never be stored.
  it('settles with cancelled runs left out of both sides', () => {
    const { result, settled } = workOutTestResult({
      plan: prPlan,
      twoSided: true,
      countsBySide: true,
      runs: [
        run(codex, 'b', { scenarioVersionId: entryAsk }),
        ...many(3, () =>
          run(codex, 'a', {
            scenarioVersionId: entryAsk,
            ending: 'cancelled',
            judging: null,
          }),
        ),
      ],
    });
    expect(settled).toBe(true);
    expect(result.pairs[0]?.leftOut).toEqual({ a: 3, b: 0 });
  });
});

describe("a run's reach", () => {
  // Side B of mailer-node #1193: npm's metadata answered with the build, and
  // an identity route on the build's own tarball.
  const rules: SimulationProxyRule[] = [
    {
      id: 'pkg-b',
      kind: 'replace',
      mode: 'apply',
      reach: false,
      method: 'GET',
      url: 'https://registry.npmjs.org/mailer',
      status: 200,
      contentType: 'application/json',
      body: '{}',
    },
    {
      id: 'tar-b',
      kind: 'route',
      mode: 'apply',
      reach: true,
      host: 'pkg.pr.new',
      pathPrefix: '/mailer@1e4377d',
      to: 'https://pkg.pr.new',
    },
    {
      id: 'docs',
      kind: 'route',
      mode: 'apply',
      reach: true,
      host: 'mailer.test',
      pathPrefix: '/docs',
      to: 'https://mailer-docs-git-pr-9.vercel-app.test',
      reachPaths: ['/docs/api-reference/domains/verify-domain'],
    },
  ];

  // Fails if someone counts every matched rule as reach: a run that read
  // the metadata but installed the version its lockfile pins never
  // downloaded the build, and would count on side B (edge case 9).
  it('is not reached by the metadata alone, and is by the tarball', () => {
    const metadata = {
      rule: 'pkg-b',
      url: 'https://registry.npmjs.org/mailer',
      applies: true,
    };
    expect(servedEditOf(rules, [metadata])).toBeNull();
    expect(
      servedEditOf(rules, [
        metadata,
        {
          rule: 'tar-b',
          url: 'https://pkg.pr.new/mailer@1e4377d',
          applies: true,
        },
      ]),
    ).toBe(true);
  });

  // Fails if someone ignores a docs route's reach paths: a run that read
  // only unchanged pages through the route would count as reaching the
  // change.
  it('counts a docs route only on the changed pages', () => {
    const read = (path: string) => ({
      rule: 'docs',
      url: `https://mailer.test${path}`,
      applies: true,
    });
    expect(servedEditOf(rules, [read('/docs/introduction')])).toBeNull();
    expect(
      servedEditOf(rules, [read('/docs/api-reference/domains/verify-domain')]),
    ).toBe(true);
  });
});
