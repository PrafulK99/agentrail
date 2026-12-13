/**
 * The code checks an edit passes before it is stored. Pure. Check 3, the per-sentence model question, is the edit
 * writer's: it runs on the sentences `addedParts` returns.
 *
 * 1. Every cited fact is live in the published version, of the company or a
 *    product, with a source on a company surface: a real page cited for an
 *    invented sentence is refused by the fact, not the address.
 * 2. Every value-like token in an added sentence or row appears in a cited
 *    fact's value or source excerpt: "Runs Ubuntu 24.04 on 2 vCPU" passes
 *    only if a cited fact holds "24.04" and "2".
 * 4. Each `before` occurs exactly once in the captured live page.
 * 5. No added sentence addresses AI agents, and neither the ask nor its
 *    success check is copied in.
 */

/** A live fact of the company or a product, as its text and its sources. */
export interface CheckedFact {
  /** The fact's value as text, in which tokens are looked for. */
  readonly valueText: string;
  readonly sources: readonly {
    readonly url: string;
    readonly excerpt: string | null;
  }[];
}

/** One changed target as the writer answered it. */
export type WrittenTarget =
  | {
      readonly change: 'passages';
      readonly url: string;
      readonly passages: readonly {
        readonly before: string;
        readonly after: string;
        readonly factIds: readonly string[];
      }[];
    }
  | {
      readonly change: 'new_file';
      readonly url: string;
      readonly body: string;
      readonly factIds: readonly string[];
    };

/** An added sentence or table row and the facts it cites. */
export interface AddedPart {
  readonly text: string;
  readonly factIds: readonly string[];
}

export type CheckOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly check: 1 | 2 | 4 | 5;
      readonly reason: string;
    };

const SENTENCES = new Intl.Segmenter('en', { granularity: 'sentence' });

/**
 * Sentences and table rows of a text, trimmed, empty ones dropped: a table
 * row is one part; prose is split into sentences by `Intl.Segmenter`.
 */
function partsOf(text: string): string[] {
  return text
    .split('\n')
    .flatMap((line) =>
      line.trim().startsWith('|')
        ? [line]
        : [...SENTENCES.segment(line)].map(({ segment }) => segment),
    )
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** The sentences and rows each target adds: in `after` and not in `before`. */
export function addedParts(targets: readonly WrittenTarget[]): AddedPart[] {
  return targets.flatMap((target) =>
    target.change === 'new_file'
      ? partsOf(target.body).map((text) => ({
          text,
          factIds: target.factIds,
        }))
      : target.passages.flatMap((passage) => {
          const kept = new Set(partsOf(passage.before));
          return partsOf(passage.after)
            .filter((text) => !kept.has(text))
            .map((text) => ({ text, factIds: passage.factIds }));
        }),
  );
}

/**
 * Value-like tokens: code spans, URLs and hosts, scoped packages, command
 * flags, and numbers with or without a unit.
 */
export function valueTokens(text: string): string[] {
  const tokens = new Set<string>();
  let rest = text.replace(/`([^`]+)`/gu, (_, code: string) => {
    tokens.add(code.trim());
    return ' ';
  });
  rest = rest.replace(
    /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)|]*)?/giu,
    (address) => {
      tokens.add(address.replace(/[.,;:]+$/u, ''));
      return ' ';
    },
  );
  rest = rest.replace(/@[\w.-]+\/[\w.-]+|(?<!\w)--?[a-z][\w-]*/giu, (word) => {
    tokens.add(word);
    return ' ';
  });
  for (const number of rest.match(/\d+(?:[.,]\d+)*/gu) ?? [])
    tokens.add(number);
  return [...tokens].filter((token) => token.length > 0);
}

const ADDRESSED_TO_AGENTS =
  /\b(?:AI|coding|LLM)\s+agents?\b|\b(?:LLMs?|language models?)\b|\bif you are an (?:AI|agent)\b/iu;

function squashed(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim();
}

export function checkEdit(input: {
  readonly targets: readonly WrittenTarget[];
  /** Live facts of the company and its products, by id. */
  readonly facts: ReadonlyMap<string, CheckedFact>;
  /** Whether a source address is on the company's or a product's surface. */
  readonly isCompanySource: (url: string) => boolean;
  /** Each passages target's captured live body, by URL. */
  readonly captured: ReadonlyMap<string, string>;
  /** The scenario's ask and its success check, never copied in. */
  readonly askTexts: readonly string[];
}): CheckOutcome {
  const parts = addedParts(input.targets);
  const cited = new Set(parts.flatMap((part) => part.factIds));
  for (const id of cited) {
    const fact = input.facts.get(id);
    if (fact === undefined)
      return { ok: false, check: 1, reason: `fact ${id} is not live` };
    if (!fact.sources.some((source) => input.isCompanySource(source.url)))
      return {
        ok: false,
        check: 1,
        reason: `fact ${id} has no source on a company surface`,
      };
  }
  for (const part of parts) {
    const haystack = part.factIds
      .flatMap((id) => {
        const fact = input.facts.get(id);
        return fact === undefined
          ? []
          : [fact.valueText, ...fact.sources.map((s) => s.excerpt ?? '')];
      })
      .join('\n')
      .toLowerCase();
    const missing = valueTokens(part.text).find(
      (token) => !haystack.includes(token.toLowerCase()),
    );
    if (missing !== undefined)
      return {
        ok: false,
        check: 2,
        reason: `"${missing}" is in no cited fact`,
      };
  }
  for (const target of input.targets) {
    if (target.change !== 'passages') continue;
    const body = input.captured.get(target.url);
    if (body === undefined)
      return { ok: false, check: 4, reason: `${target.url} was not captured` };
    for (const { before } of target.passages) {
      const first = body.indexOf(before);
      if (first === -1 || body.indexOf(before, first + 1) !== -1)
        return {
          ok: false,
          check: 4,
          reason: `a passage is not found exactly once in ${target.url}`,
        };
    }
  }
  const asks = input.askTexts.map(squashed).filter((ask) => ask.length > 0);
  for (const part of parts) {
    if (ADDRESSED_TO_AGENTS.test(part.text))
      return { ok: false, check: 5, reason: 'a sentence addresses AI agents' };
    const text = squashed(part.text);
    if (asks.some((ask) => text.includes(ask)))
      return {
        ok: false,
        check: 5,
        reason: 'a sentence copies the ask or its success check',
      };
  }
  return { ok: true };
}
