/**
 * The causes code decides. Asked only while a row has no cause, and never changed once set. Every
 * other cause needs the model question, which counts only once measured: those rows show with no cause label. Pure.
 */
import type {
  BrandSurfaceKind,
  BrandVaultSnapshot,
  RecommendationCause,
} from '@agentrail/contracts';

import type { RecommendationCausePromptInput } from '../../prompts/recommendations/cause.js';
import type { FactIndex, Observation } from './observe.js';

export interface RecommendationCauseResult {
  /** False when the triage model confirmed this is not a real product problem. */
  readonly isProductProblem: boolean;
  readonly cause: RecommendationCause | null;
  /** One concise factual sentence grounded in the recorded exchange, when written. */
  readonly summary: string | null;
}

export interface RecommendationCauseModel {
  /** Null means the provider failed and the adapter reported it. */
  classify(
    question: RecommendationCausePromptInput,
  ): Promise<RecommendationCauseResult | null>;
}

/**
 * Only ask the cause model when there is concrete agent quote or error reply
 * evidence to classify; blank evidence abstains without spending a model call.
 */
export function causeQuestion(
  input: RecommendationCausePromptInput,
): RecommendationCausePromptInput | undefined {
  const hasQuote = input.quote !== null && input.quote.trim().length > 0;
  const hasReplyText =
    input.reply?.text !== null &&
    input.reply?.text !== undefined &&
    input.reply.text.trim().length > 0;
  const hasErrorStatus =
    input.reply?.status !== null &&
    input.reply?.status !== undefined &&
    input.reply.status >= 400;
  if (!hasQuote && !hasReplyText && !hasErrorStatus) return undefined;
  return input;
}

/** Whether each picked-a-competitor run fetched a company host before its answer; absent when its record was not read. */
export type CompanyFetches = ReadonlyMap<string, boolean>;

const AGENT_SURFACES: ReadonlySet<BrandSurfaceKind> = new Set([
  'api',
  'sdk',
  'cli',
  'mcp_server',
]);

function most(hits: readonly Observation[], test: (o: Observation) => boolean) {
  return hits.filter(test).length * 2 > hits.length;
}

export function decideCause(input: {
  readonly hits: readonly Observation[];
  readonly findOrChoose: boolean;
  readonly fetches: CompanyFetches;
  readonly snapshot: BrandVaultSnapshot;
  readonly facts: FactIndex;
}): RecommendationCause | null {
  const { hits } = input;
  if (hits.length === 0) return null;
  if (input.findOrChoose)
    // A run whose record was not read, or whose mentions judging could not
    // answer, is not proof it never found the product.
    return most(
      hits,
      (o) =>
        input.fetches.get(o.run.runId) === false &&
        o.run.namedJudged &&
        !o.run.namedProduct,
    )
      ? 'couldnt_find_it'
      : null;
  if (
    most(
      hits,
      // A 404/410 on docs/website, or an empty-body 404/410, is a missing page
      // or endpoint; API/MCP/web-app 404s with a response body are classified
      // by the triage model so domain "not found" states are not mislabeled.
      (o) =>
        (o.reply?.status === 404 || o.reply?.status === 410) &&
        (o.surface === 'docs' ||
          o.surface === 'website' ||
          o.reply.text === null),
    )
  )
    return 'missing_surface';
  const walls = hits.filter((o) => o.wallFactIds.length > 0);
  if (walls.length > 0 && most(hits, (o) => o.wallFactIds.length > 0))
    return humanOnlyWall(
      input.snapshot,
      input.facts,
      walls.flatMap((o) => o.wallFactIds),
    )
      ? 'human_only_wall'
      : null;
  return null;
}

/**
 * Proven only when the vault has captured at least one of the product's or
 * the company's API, SDK, CLI or MCP server surfaces, and the capability or
 * access path owning each cited fact has no operation on any of them. No such surface captured is a gap in research, not proof.
 */
function humanOnlyWall(
  snapshot: BrandVaultSnapshot,
  facts: FactIndex,
  factIds: readonly string[],
): boolean {
  return factIds.every((id) => {
    const holder = facts.get(id)?.holder;
    if (holder === undefined || holder.kind === 'other') return false;
    const owner =
      snapshot.products.find((p) => p.key === holder.ownerKey) ??
      (snapshot.company.key === holder.ownerKey ? snapshot.company : undefined);
    if (owner === undefined) return false;
    const captured = new Set(
      [...owner.surfaces, ...snapshot.company.surfaces]
        .filter((s) => AGENT_SURFACES.has(s.kind))
        .map((s) => `${s.kind}\n${s.key}`),
    );
    if (captured.size === 0) return false;
    const entity = (
      holder.kind === 'capability' ? owner.capabilities : owner.access_paths
    ).find((e) => e.key === holder.key);
    if (entity === undefined) return false;
    return !(entity.facts.operation ?? []).some(
      (operation) =>
        operation.entity !== undefined &&
        captured.has(`${operation.entity.kind}\n${operation.entity.key}`),
    );
  });
}
