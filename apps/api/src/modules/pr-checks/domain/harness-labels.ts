/**
 * How a pair is named on GitHub: by its harness only, never its model or provider,
 * because a comment on a public repository is public. A harness that ran
 * more than one model is numbered, "Codex · model 1", "Codex · model 2", in
 * the order of the model ids, so the same models get the same numbers on
 * every check.
 */

export interface GithubPair {
  /** The pair's `simulation_agent_models` id. */
  readonly id: string;
  /** `simulation_agents.display_name` ("Claude Code"). */
  readonly harnessName: string;
  /** `simulation_agent_models.model`: orders the numbering, never shown. */
  readonly modelId: string;
}

/** Each pair's label on GitHub, by pair id. */
export function githubLabels(
  pairs: readonly GithubPair[],
): ReadonlyMap<string, string> {
  const byHarness = Map.groupBy(pairs, (pair) => pair.harnessName);
  const labels = new Map<string, string>();
  for (const [harness, group] of byHarness) {
    if (group.length === 1) {
      for (const pair of group) labels.set(pair.id, harness);
      continue;
    }
    [...group]
      .sort((a, b) => a.modelId.localeCompare(b.modelId))
      .forEach((pair, index) => {
        labels.set(pair.id, `${harness} · model ${String(index + 1)}`);
      });
  }
  return labels;
}
