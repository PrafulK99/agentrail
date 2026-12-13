import { diffWords } from 'diff';

export type Greeting = 'morning' | 'afternoon' | 'evening';

/** Default matches the design. The drag stops at the min and max, and also
 *  leaves the sidebar plus the page at least `pageFloor` wide. */
export const panelWidth = {
  initial: 400,
  min: 360,
  max: 640,
  pageFloor: 720,
} as const;

export function clampPanelWidth(width: number, viewportWidth: number): number {
  const room = Math.max(panelWidth.min, viewportWidth - panelWidth.pageFloor);
  const max = Math.min(panelWidth.max, room);
  return Math.min(max, Math.max(panelWidth.min, Math.round(width)));
}

export function greetingFor(hour: number): Greeting {
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

/** The conversations whose title holds the query, ignoring case. */
export function titlesMatching<T extends { title: string }>(
  conversations: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...conversations];
  return conversations.filter((conversation) =>
    conversation.title.toLowerCase().includes(needle),
  );
}

/** One attempt, as the attempts list gives it: how it ended and its usage. */
export interface SpendAttempt {
  readonly ending: string | null;
  readonly usage: {
    readonly tokensIn: string | null;
    readonly tokensOut: string | null;
    readonly providerCalls: number | null;
    readonly cost: string | null;
  };
}

/**
 * What an ended run spent. An attempt that ended
 * `could_not_start` and recorded no usage never ran the agent, so it spent
 * nothing. Any other attempt with no cost is "Not priced": a finished Cursor
 * run records no usage at all, because the gateway cannot count its traffic,
 * and its spend is unknown, never nothing. Nothing when every attempt spent
 * nothing (or there were none); otherwise the sum of the costs.
 */
export function runSpendOf(
  attempts: readonly SpendAttempt[],
):
  | { readonly kind: 'nothing' }
  | { readonly kind: 'not_priced' }
  | { readonly kind: 'spent'; readonly usd: string } {
  const spending = attempts.filter(
    ({ ending, usage }) =>
      !(
        ending === 'could_not_start' &&
        usage.tokensIn === null &&
        usage.tokensOut === null &&
        usage.providerCalls === null &&
        usage.cost === null
      ),
  );
  if (spending.length === 0) return { kind: 'nothing' };
  if (spending.some(({ usage }) => usage.cost === null))
    return { kind: 'not_priced' };
  const usd = spending.reduce((sum, { usage }) => sum + Number(usage.cost), 0);
  return { kind: 'spent', usd: usd.toFixed(6) };
}

/** One part of an edit's word difference, in the order the card shows it. */
export type EditPart =
  | { readonly kind: 'same' | 'removed' | 'added'; readonly value: string }
  | { readonly kind: 'arrow' };

/**
 * An edit's value as the card shows it: whole, before → after, when
 * it keeps none of its words; otherwise word by word, with an arrow between
 * removed text and the text added in its place, so removed and added never
 * read as one value (samples 1 → 3 as "13", a URL's /docs → /pricing as
 * "docspricing").
 */
export function editDiffOf(
  before: string,
  after: string,
):
  | { readonly kind: 'whole'; readonly before: string; readonly after: string }
  | { readonly kind: 'words'; readonly parts: readonly EditPart[] } {
  const parts = diffWords(before, after);
  if (!parts.some((part) => !part.added && !part.removed))
    return { kind: 'whole', before, after };
  return {
    kind: 'words',
    parts: parts.flatMap((part, index): EditPart[] => {
      if (part.added)
        return parts[index - 1]?.removed === true
          ? [{ kind: 'arrow' }, { kind: 'added', value: part.value }]
          : [{ kind: 'added', value: part.value }];
      return [{ kind: part.removed ? 'removed' : 'same', value: part.value }];
    }),
  };
}
