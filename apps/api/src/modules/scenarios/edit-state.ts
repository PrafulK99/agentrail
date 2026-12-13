import type { ScenarioWriteRequest } from '@agentrail/contracts';

// Links are sets: a read returning them in a different order is the same
// editable state. Every editable scalar is compared, without audit fields.
// Optional fields (browser, surface, starterMode, starterRepositoryId,
// judgeInstructions) are compared only when the client sent them.
function comparable(
  state: ScenarioWriteRequest,
  opts: {
    browser: boolean;
    surface: boolean;
    starter: boolean;
    judgeInstructions: boolean;
  },
) {
  return JSON.stringify([
    ...(opts.browser ? [state.browser] : []),
    ...(opts.surface ? [state.surface ?? null] : []),
    ...(opts.starter
      ? [state.starterMode ?? null, state.starterRepositoryId ?? null]
      : []),
    ...(opts.judgeInstructions ? [state.judgeInstructions ?? null] : []),
    state.productKey,
    state.workflowId,
    state.topicId,
    state.kind,
    state.competitorKey,
    state.ask,
    state.persona,
    state.heldOut,
    [...new Set(state.tagIds)].sort(),
    [...new Set(state.agentModelIds)].sort(),
  ]);
}
export function sameScenarioState(
  expected: ScenarioWriteRequest,
  current: ScenarioWriteRequest,
) {
  const opts = {
    browser: expected.browser !== undefined,
    surface: expected.surface !== undefined,
    starter:
      expected.starterMode !== undefined ||
      expected.starterRepositoryId !== undefined,
    judgeInstructions: expected.judgeInstructions !== undefined,
  };
  return comparable(expected, opts) === comparable(current, opts);
}
