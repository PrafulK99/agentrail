/**
 * The three lines and the copy prompt, written by code from stored facts, never a model, so
 * they state nothing the runs do not. The headline never holds an address;
 * no line holds internal state, a cause before it is set, or a promise of a
 * fix. Pure.
 */
import type {
  RecommendationEdit,
  RecommendationLastPass,
  RecommendationStage,
  RecommendationStatus,
  RecommendationShownWhatHappened,
  RecommendationWhatHappened,
} from '@agentrail/contracts';

/** What a reader of the three lines needs from a row. */
export interface WordingInput {
  readonly whatHappened: RecommendationWhatHappened;
  /** A competitor pick on an ask that named the company's product. */
  readonly switched: boolean;
  readonly stage: RecommendationStage;
  readonly status: RecommendationStatus;
  /** The user ask behind a find or choose recommendation, when available. */
  readonly askText?: string | null;
  readonly lastPass: RecommendationLastPass;
  /** The pair names, by agent model id. */
  readonly names: ReadonlyMap<string, string>;
}

/**
 * Works only on some pairs: one pair clear (at least two runs
 * reached it, none hit it) beside a pair that hit it.
 */
export function shownWhatHappened(
  whatHappened: RecommendationWhatHappened,
  lastPass: RecommendationLastPass,
): RecommendationShownWhatHappened {
  const clear = lastPass.pairs.some((p) => p.reached >= 2 && p.hit === 0);
  const hit = lastPass.pairs.some((p) => p.hit > 0);
  return clear && hit ? 'works_only_on_some_pairs' : whatHappened;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

function nameOf(input: WordingInput, agentModelId: string): string {
  return input.names.get(agentModelId) ?? 'an agent';
}

export function headline(input: WordingInput): string {
  const { lastPass } = input;
  const product = lastPass.productName;
  if (input.whatHappened === 'picked_a_competitor') {
    const competitors = list(
      lastPass.choices.slice(0, 2).map((c) => c.product),
    );
    const chosen = competitors.length > 0 ? competitors : 'other products';
    if (input.switched)
      return `Agents asked to use ${product} switch to ${chosen}`;
    return lastPass.topic === null
      ? `Agents choose ${chosen} over ${product}`
      : `Agents choose ${chosen} when asked about ${lastPass.topic}`;
  }
  const job = lastPass.step?.workflowTitle;
  return job === undefined
    ? `Agents can't use ${product}`
    : `Agents can't ${lowerFirst(job)} with ${product}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

const MAX_REPLY_LENGTH = 160;
const HTML_REPLY =
  /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)|<\/(?:head|body)>|<meta\s/i;

/**
 * Fallback reply formatter used when no model-written `lastPass.summary` is
 * stored: drops HTML pages (so callers fall back to HTTP status), normalizes
 * whitespace, and caps length.
 */
export function summarizeReplyText(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || HTML_REPLY.test(trimmed)) return null;
  const normalized = trimmed.replace(/\s+/g, ' ');
  return normalized.length <= MAX_REPLY_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_REPLY_LENGTH - 1).trimEnd()}…`;
}

function useWhere(
  lastPass: RecommendationLastPass,
  v: (present: string, pastTense: string) => string,
): string {
  if (lastPass.step !== null)
    return `They ${v('get', 'got')} to the ${lastPass.step.stepTitle} step`;
  if (lastPass.request !== null)
    return `They ${v('call', 'called')} ${lastPass.request}`;
  return `They ${v('use', 'used')} it`;
}

function useReplied(
  lastPass: RecommendationLastPass,
  v: (present: string, pastTense: string) => string,
): string {
  const replyText = summarizeReplyText(lastPass.reply?.text ?? null);
  if (replyText !== null)
    return `, ${lastPass.productName} ${v('replies', 'replied')} "${replyText}"`;
  const status = lastPass.reply?.status ?? null;
  return status === null
    ? ''
    : `, ${lastPass.productName} ${v('replies', 'replied')} ${status}`;
}

/**
 * The one line, in the present while agents still hit it and in the past
 * once runs show it gone: a Fixed card never says agents stop today.
 */
export function line(input: WordingInput): string {
  const { lastPass } = input;
  const product = lastPass.productName;
  const past = input.status === 'fixed';
  const v = (present: string, pastTense: string) =>
    past ? pastTense : present;
  if (input.stage === 'find')
    return lastPass.quote === null
      ? `They ${v('never reach', 'never reached')} ${product}.`
      : `They ${v('never reach', 'never reached')} ${product} — "${lastPass.quote}"`;
  if (input.stage === 'choose')
    return lastPass.quote === null
      ? `They ${v('get', 'got')} to ${product} and ${v('choose', 'chose')} another.`
      : `They ${v('read', 'read')} about ${product} and ${v('choose', 'chose')} another, saying: "${lastPass.quote}"`;
  if (!past && lastPass.summary != null && lastPass.summary.trim().length > 0) {
    return lastPass.summary.trim();
  }
  const where = useWhere(lastPass, v);
  const replied = useReplied(lastPass, v);
  switch (input.whatHappened) {
    case 'recovered':
      return `${where}${replied}, and they ${v('find', 'found')} a way past it.`;
    case 'finished_with_extra_steps':
      return `They ${v('finish', 'finished')}, in more steps than the shortest run on the same agent.`;
    case 'picked_a_competitor':
      return `${where}${replied}, and they ${v('switch', 'switched')} to ${list(lastPass.choices.map((c) => c.product)) || 'another product'}.`;
    case 'blocked':
      return `${where}${replied}, and they ${v('stop', 'stopped')}.`;
  }
}

export function affects(input: WordingInput): string {
  const tested = input.lastPass.pairs.filter((p) => p.reached > 0);
  const hit = tested.filter((p) => p.hit > 0);
  if (hit.length === 0) return 'No agent hit this in the last 7 days.';
  if (hit.length === tested.length && tested.length > 1)
    return 'Affects all agents tested.';
  const counts = hit
    .map(
      (p) => `${nameOf(input, p.agentModelId)}: ${p.hit} of ${p.reached} tries`,
    )
    .join('; ');
  const clear = tested
    .filter((p) => p.hit === 0 && p.reached >= 2)
    .map((p) => nameOf(input, p.agentModelId));
  return clear.length === 0
    ? `Affects ${counts} this week.`
    : `Affects ${counts} this week. ${list(clear)} ${clear.length === 1 ? 'finishes' : 'finish'}.`;
}

/**
 * Copy prompt for your coding agent, evidence only: what agents
 * did, the request, the product's reply and the agent's words, and the counts;
 * no cause and no fix.
 */
export function evidencePrompt(input: WordingInput): string {
  const { lastPass } = input;
  const parts = [
    `AI coding agents hit a problem with ${lastPass.productName}, seen in Agentrail's simulation runs.`,
    '',
    headline(input),
    line(input),
    affects(input),
    ...(input.askText ? ['', `User ask: "${input.askText}"`] : []),
  ];
  // A heading with nothing under it reads as missing data to the agent the
  // prompt is pasted into: no pair reached this point in the last 7 days.
  if (lastPass.pairs.length > 0)
    parts.push(
      '',
      'Per agent, runs that reached this point and runs that hit the problem in the last 7 days:',
      ...lastPass.pairs.map(
        (p) => `- ${nameOf(input, p.agentModelId)}: ${p.hit} of ${p.reached}`,
      ),
    );
  if (lastPass.choices.length > 0)
    parts.push(
      '',
      'What the agents chose instead:',
      ...lastPass.choices.map(
        (c) => `- ${c.product}: ${c.runs} ${c.runs === 1 ? 'run' : 'runs'}`,
      ),
    );
  const evidence: string[] = [];
  if (lastPass.request !== null) evidence.push(`Request: ${lastPass.request}`);
  if (lastPass.reply !== null) {
    const replyText = summarizeReplyText(lastPass.reply.text);
    const formatted = [
      lastPass.reply.status === null ? null : String(lastPass.reply.status),
      replyText,
    ]
      .filter((part) => part !== null)
      .join(' ');
    if (formatted.length > 0)
      evidence.push(`${lastPass.productName} replied: ${formatted}`);
  }
  if (lastPass.quote !== null)
    evidence.push(`The agent said: "${lastPass.quote}"`);
  if (evidence.length > 0) parts.push('', 'One run, as recorded:', ...evidence);
  parts.push('', `Find why agents hit this in our product and fix it.`);
  return parts.join('\n');
}

/** One pair's tested result, as the tested-fix prompt states it. */
export interface TestedPair {
  readonly name: string;
  readonly result: string;
  readonly finish: {
    readonly a: { readonly done: number; readonly counted: number };
    readonly b: { readonly done: number; readonly counted: number };
  } | null;
}

/**
 * Copy prompt for your coding agent once a test of the edit helped: the issue, each changed address and its passages
 * exactly as stored and tested, and the result, telling the agent to apply
 * exactly the edit, change nothing else, and stop if it cannot find where a
 * page lives.
 */
export function testedFixPrompt(
  input: WordingInput,
  edit: Extract<RecommendationEdit, { kind: 'content' }>,
  pairs: readonly TestedPair[],
): string {
  const parts = [
    `AI coding agents hit a problem with ${input.lastPass.productName}, seen in Agentrail's simulation runs.`,
    '',
    headline(input),
    line(input),
    affects(input),
    '',
    'Agentrail tested the change below: agents saw the live product with these passages swapped in, against the product as it is.',
    ...pairs.map((p) =>
      p.finish === null
        ? `- ${p.name}: ${p.result}`
        : `- ${p.name}: ${p.result}, finished ${p.finish.b.done} of ${p.finish.b.counted} with the change against ${p.finish.a.done} of ${p.finish.a.counted} without`,
    ),
    '',
    'The change:',
  ];
  for (const target of edit.targets) {
    parts.push('', `${target.method} ${target.url}`);
    if (target.change === 'new_file')
      parts.push(
        `This address answers 404 today. Serve this file there, as ${target.contentType}:`,
        '<<<',
        target.body,
        '>>>',
      );
    else
      for (const passage of target.passages)
        parts.push(
          'Replace this passage:',
          '<<<',
          passage.before,
          '>>>',
          'with:',
          '<<<',
          passage.after,
          '>>>',
        );
  }
  parts.push(
    '',
    'Apply exactly these changes and change nothing else. Find the source file each page or response is built from. If you cannot find where a page lives, stop and say so.',
  );
  return parts.join('\n');
}
