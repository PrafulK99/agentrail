import type {
  CaptureBundle,
  Finding,
  Observation,
  Assertion,
} from '@agentrail/readiness-contracts';
import {
  observations,
  pageFor,
  unavailable,
  assertion,
  body,
  finding,
} from './http.js';
import { parseMarkdown } from './markdown.js';
export function llmsIndexFor(
  indexes: readonly string[],
  target: string,
): string | null {
  const page = new URL(target);
  return (
    [...indexes]
      .filter((index) => {
        const url = new URL(index);
        return (
          url.origin === page.origin &&
          url.pathname.endsWith('/llms.txt') &&
          // A page without a trailing slash is its own folder, as the
          // collector reads it: /docs/mcp/llms.txt covers /docs/mcp.
          (page.pathname + '/').startsWith(url.pathname.slice(0, -8))
        );
      })
      .sort(
        (a, b) =>
          new URL(b).pathname.length - new URL(a).pathname.length ||
          (a < b ? -1 : 1),
      )[0] ?? null
  );
}

export function evaluateLlms(bundle: CaptureBundle): Finding[] {
  const captured = observations(bundle);
  const indexes = captured.filter((o) =>
    new URL(o.requestedUrl).pathname.endsWith('/llms.txt'),
  );
  const seen = new Set<string>();
  return bundle.surfaces.flatMap((surface) => {
    if (seen.has(surface.url)) return [];
    seen.add(surface.url);
    const entry = pageFor(bundle, surface.url);
    // The llms.txt next to where the entry page landed: after a redirect to
    // another host, that host's file is the one agents read. A surface whose
    // entry page was never read is looked up at its own address.
    const landed = entry?.finalUrl ?? surface.url;
    const available = indexes.filter((o) => o.state !== 'missing');
    const selected =
      llmsIndexFor(
        available.map((o) => o.requestedUrl),
        landed,
      ) ??
      llmsIndexFor(
        indexes.map((o) => o.requestedUrl),
        landed,
      );
    const index = selected
      ? indexes.find((o) => o.requestedUrl === selected)
      : undefined;
    return [
      finding(
        'foundation.llms',
        surface.url,
        bundle.surfaces.filter((s) => s.url === surface.url).map((s) => s.id),
        [llmsAssertion(index, entry)],
      ),
    ];
  });
}

function llmsAssertion(
  index: Observation | undefined,
  entry: Observation | undefined,
): Assertion {
  // A file robots.txt refuses to agents is one agents cannot read: a failure.
  if (index?.reasonCode === 'destination.robots_disallowed')
    return assertion('document', 'fail', 'llms.robots_disallowed', [index]);
  const issue = unavailable(index ?? entry);
  if (issue || !index)
    return assertion(
      'document',
      'unverified',
      issue ?? 'collection.not_observed',
      index ? [index] : [],
    );
  if (index.state === 'missing')
    return assertion('document', 'fail', 'llms.missing', [index]);
  const parsed = parseMarkdown(body(index));
  if (!parsed.complete)
    return assertion('document', 'unverified', 'llms.truncated', [index]);
  const invalid = parsed.html || !parsed.headings.some(Boolean);
  return assertion(
    'document',
    invalid ? 'fail' : 'pass',
    invalid ? 'llms.invalid_document' : 'llms.complete',
    [index],
  );
}
