import type {
  BrandDocumentStatus,
  CaptureResult,
  ResearchRunSource,
} from '@agentrail/contracts';

/**
 * What a run couldn't read, as the Brand Vault page says it: one fixed sentence
 * per reason, with how many pages it covers. Pure: the reasons come from the
 * run's capture request results and its private sources.
 */

type UnreadStatus = Exclude<BrandDocumentStatus, 'read'>;

const REASONS: readonly UnreadStatus[] = [
  'not_found',
  'login_wall',
  'needs_javascript',
  'blocked',
  'timeout',
];

// "1 page could not be read because it …" / "3 pages could not be read because they …"
const BECAUSE: Record<UnreadStatus, { one: string; many: string }> = {
  not_found: { one: 'it no longer exists', many: 'they no longer exist' },
  login_wall: { one: 'it needs a sign-in', many: 'they need a sign-in' },
  needs_javascript: {
    one: 'it shows no text, even in a browser',
    many: 'they show no text, even in a browser',
  },
  blocked: {
    one: 'the site refused to show it',
    many: 'the site refused to show them',
  },
  timeout: {
    one: 'it took too long to answer',
    many: 'they took too long to answer',
  },
};

export function unreadableSources(input: {
  results: readonly CaptureResult[];
  sources: readonly ResearchRunSource[];
}): string[] {
  const counts = new Map<UnreadStatus, number>();
  for (const { status } of [...input.results, ...input.sources]) {
    if (status === 'read') continue;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return REASONS.flatMap((status) => {
    const count = counts.get(status);
    if (count === undefined) return [];
    const reason = BECAUSE[status];
    return [
      count === 1
        ? `1 page could not be read because ${reason.one}.`
        : `${String(count)} pages could not be read because ${reason.many}.`,
    ];
  });
}
