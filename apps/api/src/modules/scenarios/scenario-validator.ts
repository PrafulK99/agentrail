import {
  productNames,
  type BrandVaultSnapshot,
  type ScenarioKind,
  type SnapshotCompetitor,
  type WorkflowContent,
} from '@agentrail/contracts';

/**
 * The code checks on a drafted ask, against the vault
 * version it was drafted from. Every match is whole-word and ignores case:
 *
 * - a named ask names the product, and a not-named ask doesn't;
 * - a not-named ask doesn't name the product's category either;
 * - a head-to-head ask names the product and its competitor, and no other
 *   competitor; a name two parties share counts only with its domain;
 * - no step or signal detail (an API path, a binary, an MCP tool) is in the
 *   ask; a surface may be named, as people ask that way.
 *
 * Reasons are data, for the drafting retry and the logs.
 */

export type ScenarioValidation =
  | { readonly kind: 'valid' }
  | { readonly kind: 'rejected'; readonly reasons: readonly string[] };

export function validateScenario(input: {
  readonly snapshot: BrandVaultSnapshot;
  readonly productKey: string;
  readonly kind: ScenarioKind;
  readonly competitorKey: string | null;
  readonly askText: string;
  /** The workflow's content; absent for a Preference-only ask. */
  readonly content: WorkflowContent | undefined;
}): ScenarioValidation {
  const { snapshot, askText } = input;
  const reasons: string[] = [];
  // The ask text's one length cap, as `scenario_versions` stores it.
  if (askText.trim().length === 0) reasons.push('The scenario is empty.');
  if (askText.trim().length > 4_000)
    reasons.push('The scenario is longer than 4,000 characters.');
  const productTerms = askNamesOf(snapshot, input.productKey);
  const namesProduct = productTerms.some((term) => mentions(askText, term));

  if (input.kind === 'not_named' && namesProduct)
    reasons.push('A not-named scenario names the product.');
  if (input.kind !== 'not_named' && !namesProduct)
    reasons.push(
      `A ${input.kind.replace(/_/g, '-')} scenario doesn't name the product.`,
    );

  reasons.push(...categoryReasons(input), ...competitorReasons(input));

  // A binary or tool often carries the product's own name (the `mailer`
  // binary), which a named ask must say: names are checked above.
  const ownNames = new Set(productTerms.map((term) => term.toLowerCase()));
  for (const detail of detailsOf(input.content).filter(
    (each) => !ownNames.has(each.toLowerCase()),
  )) {
    if (mentions(askText, detail))
      reasons.push(`The scenario gives away a step: it names ${detail}.`);
  }

  return reasons.length === 0
    ? { kind: 'valid' }
    : { kind: 'rejected', reasons };
}

/**
 * The words that name a product in an ask: its names and aliases not tagged
 * ambiguous (an ask has no second identifier, so "Emails" or "Inbound" alone
 * names nothing, as judging reads it), and the company's names, since people ask
 * for a feature line by the company ("Use Mailer to send emails" names
 * Transactional email; the user, 2026-11-05).
 */
export function askNamesOf(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): string[] {
  const names = productNames(snapshot, productKey);
  if (names === undefined) return [];
  return [
    ...[...names.names, ...names.aliases]
      .filter(({ scope }) => scope !== 'ambiguous')
      .map(({ text }) => text),
    ...(snapshot.company.facts.name ?? []).map(({ value }) => value.text),
  ];
}

type ScenarioInput = Parameters<typeof validateScenario>[0];

/** A not-named ask names no category of the product. */
function categoryReasons(input: ScenarioInput): string[] {
  if (input.kind !== 'not_named') return [];
  const product = input.snapshot.products.find(
    ({ key }) => key === input.productKey,
  );
  const categories = (product?.facts.category ?? []).map(
    ({ value }) => value.category,
  );
  return categories.some((category) => mentions(input.askText, category))
    ? ["A not-named scenario names the product's category."]
    : [];
}

/**
 * A head-to-head ask names its competitor and no other. A competitor is
 * named by its domain, which keys it (outside research), or by one of its
 * names. A name another party also goes by -- the company itself, or a
 * second competitor -- names nobody on its own: asks write a name with its
 * domain ("JobBoard (jobboard.example)"), and only the domain then says who is
 * meant. JobBoard, 2026-11-22: a different company called JobBoard
 * (jobboard.example) was a competitor, and the company's own name refused the ask.
 */
function competitorReasons(input: ScenarioInput): string[] {
  if (input.kind !== 'head_to_head') return [];
  const namesOf = (competitor: SnapshotCompetitor) =>
    [
      ...(competitor.facts.name ?? []).map(({ value }) => value.text),
      ...(competitor.facts.alias ?? []).map(({ value }) => value.text),
    ].map((term) => term.toLowerCase());
  const competitors = input.snapshot.competitors;
  const shared = (competitor: SnapshotCompetitor) =>
    new Set(
      [
        ...askNamesOf(input.snapshot, input.productKey),
        ...competitors
          .filter(({ key }) => key !== competitor.key)
          .flatMap((other) => namesOf(other)),
      ].map((term) => term.toLowerCase()),
    );
  const named = competitors
    .filter((competitor) => {
      if (mentions(input.askText, competitor.key)) return true;
      const others = shared(competitor);
      return namesOf(competitor).some(
        (term) => !others.has(term) && mentions(input.askText, term),
      );
    })
    .map(({ key }) => key);
  const reasons: string[] = [];
  if (input.competitorKey === null || !named.includes(input.competitorKey))
    reasons.push("A head-to-head scenario doesn't name its competitor.");
  const others = named.filter((key) => key !== input.competitorKey);
  if (others.length > 0)
    reasons.push(
      `A head-to-head scenario names another competitor too: ${others.join(', ')}.`,
    );
  return reasons;
}

/** The API paths, browser pages, binaries and MCP tools a workflow's steps and signals name. */
function detailsOf(content: WorkflowContent | undefined): string[] {
  if (content === undefined) return [];
  const details = new Set<string>();
  const add = (value: string) => {
    if (value !== '*' && value !== '/*' && value.length > 1) details.add(value);
  };
  for (const step of content.steps) {
    for (const { match } of step.alternatives) {
      if (match.kind === 'request' || match.kind === 'browser') {
        // A page with its query (`/analytics?view=agent-tools`) is also
        // given away by its bare path, and a page step by the page its
        // control opens.
        add(match.path);
        add(match.path.split('?')[0] ?? match.path);
      }
      if (match.kind === 'browser' && match.leadsTo !== undefined) {
        add(match.leadsTo);
        add(match.leadsTo.split('?')[0] ?? match.leadsTo);
      }
      if (match.kind === 'command') add(match.binary);
      // A tool named with a plain word (Mailer's `emails`) is how people
      // talk; only an identifier (`create_payout`, `sendEmail`) gives a step away.
      if (match.kind === 'mcp_call' && /[_-]|[a-z][A-Z]/.test(match.tool))
        add(match.tool);
    }
  }
  for (const result of content.results) {
    for (const signal of result.signals) {
      if (signal.kind === 'request') add(signal.path);
      if (signal.kind === 'state_read') add(signal.request.path);
      if (signal.kind === 'command') add(signal.binary);
    }
  }
  return [...details];
}

/** Whole-word and case-insensitive: "Dockyard" is in "use Dockyard here", not in "dockyards". */
export function mentions(text: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length === 0) return false;
  const isPath = trimmed.startsWith('/');
  // A path's placeholder ("/v1/payouts/{id}") stands for any one segment, so
  // "/v1/payouts/123" gives the step away too.
  const escaped = isPath
    ? trimmed
        .split(/\{[^/{}]+\}/)
        .map((part) => RegExp.escape(part))
        .join('[^/\\s?#]+')
    : RegExp.escape(trimmed);
  // A path ("/emails") counts inside a URL too.
  const before = isPath ? '' : '(^|[^\\p{L}\\p{N}_])';
  return new RegExp(`${before}${escaped}($|[^\\p{L}\\p{N}_])`, 'iu').test(text);
}
