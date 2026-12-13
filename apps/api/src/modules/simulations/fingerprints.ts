import { createHash } from 'node:crypto';

/**
 * A run's two fingerprints: SHA-256 of
 * canonical JSON, keys in the fixed order below, a part that never arrived as
 * `null` ("not reported"), never defaulted. Two runs with the same setup
 * fingerprint ran on the same setup; judging copies both into its pass and
 * Analytics groups by them.
 */

/** Until fix-test previews change it, every run's network is this. */
export const RUN_NETWORK = 'open, through the decrypting proxy';

export interface SetupParts {
  readonly start: string | null;
  readonly keyPlacement: string | null;
  readonly mcpSetting: string;
  readonly browserSetup: string | null;
  readonly repository: string | null;
  readonly commit: string | null;
  readonly agentImageDigest: string;
  readonly cpus: number | null;
  readonly memoryBytes: string | null;
  readonly environmentImageDigest: string | null;
  /**
   * Whether the attempt started signed in. Hashed only for a
   * test-account start, so no other run's fingerprint moves.
   */
  readonly startedSignedIn: boolean;
}

export interface AgentParts {
  readonly agent: string;
  readonly imageDigest: string;
  readonly modelRequested: string;
  readonly harnessVersion: string | null;
}

/** One usage row of the attempt, in the order the API took them. */
export interface ServedModel {
  readonly model: string;
  readonly outputTokens: bigint;
}

const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * The model that did most of the work: the most output tokens, and on a tie
 * the one whose first usage row the API took first. Null when no usage was
 * reported, as for Cursor, whose served model nobody reports.
 */
export function mainModelServed(usage: readonly ServedModel[]): string | null {
  const totals = new Map<string, bigint>();
  for (const row of usage) {
    totals.set(row.model, (totals.get(row.model) ?? 0n) + row.outputTokens);
  }
  let main: string | null = null;
  let most = -1n;
  for (const [model, total] of totals) {
    if (total > most) {
      main = model;
      most = total;
    }
  }
  return main;
}

/**
 * What tools the agent had: they follow from its image, the browser setup and
 * the MCP setting, so they are hashed from those and not stored.
 */
function toolsOf(parts: SetupParts) {
  return {
    agentImageDigest: parts.agentImageDigest,
    browserSetup: parts.browserSetup,
    mcpSetting: parts.mcpSetting,
  };
}

export function setupFingerprint(parts: SetupParts): string {
  return hash({
    start: parts.start,
    keyPlacement: parts.keyPlacement,
    mcpSetting: parts.mcpSetting,
    browserSetup: parts.browserSetup,
    repository: parts.repository,
    commit: parts.commit,
    tools: toolsOf(parts),
    network: RUN_NETWORK,
    cpus: parts.cpus,
    memoryBytes: parts.memoryBytes,
    environmentImageDigest: parts.environmentImageDigest,
    ...(parts.start === 'test_account' || parts.start === 'sign_up'
      ? { signedIn: parts.startedSignedIn }
      : {}),
  });
}

/** What the agent fingerprint hashes, in its fixed order. */
export function agentFingerprintInput(
  parts: AgentParts,
  usage: readonly ServedModel[],
) {
  return {
    agent: parts.agent,
    imageDigest: parts.imageDigest,
    modelRequested: parts.modelRequested,
    harnessVersion: parts.harnessVersion,
    mainModelServed: mainModelServed(usage),
    modelsServed: [...new Set(usage.map((row) => row.model))].sort(),
  };
}

export function agentFingerprint(
  parts: AgentParts,
  usage: readonly ServedModel[],
): string {
  return hash(agentFingerprintInput(parts, usage));
}
