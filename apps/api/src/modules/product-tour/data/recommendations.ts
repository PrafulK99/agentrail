import type {
  recommendationListResponseSchema,
  RecommendationListQuery,
  RecommendationDetail,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { agentModels, hoursAgo, ids, scopeFailure } from './company.js';

type List = z.infer<typeof recommendationListResponseSchema>;
const place = 'https://kestrel.example.com/docs/github';
const claudeCode = 'Claude Code · Claude Sonnet 4.6';
const codex = 'Codex · GPT-5.4';

/** Each sample's last-pass counts per pair: its detail and its Impact. */
const pairsById: Readonly<Record<string, RecommendationDetail['pairs']>> = {
  [ids.recommendation]: [
    { agentModelId: agentModels[0].id, name: claudeCode, reached: 3, hit: 2 },
    { agentModelId: agentModels[1].id, name: codex, reached: 2, hit: 1 },
  ],
  [ids.fixedRecommendation]: [
    { agentModelId: agentModels[0].id, name: claudeCode, reached: 2, hit: 0 },
  ],
};

function pairsOf(id: string) {
  return pairsById[id] ?? [];
}

function hitRunsOf(id: string) {
  return pairsOf(id).reduce(
    (sum, pair) => ({
      hit: sum.hit + pair.hit,
      reached: sum.reached + pair.reached,
    }),
    { hit: 0, reached: 0 },
  );
}

export function recommendations(
  now: Date,
  query: Pick<
    RecommendationListQuery,
    'status' | 'stage' | 'q' | 'includeHitRuns'
  > = {},
): List {
  const items: List['items'] = [
    {
      id: ids.recommendation,
      status: 'open',
      cameBack: false,
      whatHappened: 'blocked',
      failedAs: 'blocked',
      switched: false,
      cause: 'unhelpful_error',
      stage: 'use',
      surface: 'web_app',
      headline: 'Explain which repository access is missing',
      line: scopeFailure,
      affects: 'Connecting a private repository',
      mutedReason: null,
      lastSeenAt: hoursAgo(now, 8),
      test: null,
    },
    {
      id: ids.fixedRecommendation,
      status: 'fixed',
      cameBack: false,
      whatHappened: 'finished_with_extra_steps',
      failedAs: 'finished_with_extra_steps',
      switched: false,
      cause: 'wrong_or_stale_content',
      stage: 'use',
      surface: 'docs',
      headline: 'Link to the installed GitHub app from the quickstart',
      line: 'Agents found the installation settings without searching the GitHub organization.',
      affects: 'Connecting a private repository',
      mutedReason: null,
      lastSeenAt: hoursAgo(now, 70),
      test: { recheck: false, running: false, overall: 'helped' },
    },
  ];
  const search = query.q?.toLowerCase();
  const matching = items.filter(
    ({ headline }) =>
      search === undefined ||
      headline.toLowerCase().includes(search) ||
      place.includes(search),
  );
  const matchingStatus = matching.filter(
    ({ status }) => query.status === undefined || status === query.status,
  );
  const useMatches = query.stage === undefined || query.stage === 'use';
  return {
    items: (useMatches ? matchingStatus : []).map((item) =>
      query.includeHitRuns ? { ...item, hitRuns: hitRunsOf(item.id) } : item,
    ),
    nextCursor: null,
    counts: {
      status: {
        open: useMatches
          ? matching.filter(({ status }) => status === 'open').length
          : 0,
        fixed: useMatches
          ? matching.filter(({ status }) => status === 'fixed').length
          : 0,
        muted: 0,
      },
      stage: { find: 0, choose: 0, use: matchingStatus.length },
    },
  };
}

export function recommendationDetail(
  now: Date,
  id: string,
): RecommendationDetail | undefined {
  const summary = recommendations(now).items.find((item) => item.id === id);
  if (!summary) return undefined;
  return {
    ...summary,
    place,
    daysSeen: 1,
    pairs: pairsOf(id),
    choices: [],
    choseProduct: [],
    proof: null,
    runs: [{ runId: ids.run, seq: 12, name: claudeCode }],
    prompt:
      'Document that private repositories require Contents: read on the GitHub App installation.',
    edit: null,
    newestTest: null,
    afterShipping: null,
    actions: { runTest: null, addRuns: null, recheck: null },
  };
}
