import type { CaptureRequestUrl } from '@agentrail/contracts';
import { parseMarker } from '@agentrail/capture-schema';

import type { AlternativeValue } from '../../../ports/brand-research.js';

/**
 * Agentrail's edge plants a visitor marker in every link of an answer it
 * serves, as the `h` query parameter, or as a `/h/<marker>` path prefix for
 * a host whose calls an extra parameter would break. When a customer runs the edge, the pages
 * research reads carry markers minted for research's own visit, and a URL
 * that keeps one proves whoever sends it back into that visit's journey: a
 * simulation run whose prompt carried a researched URL was joined to the
 * research visit, and the collector re-fetching a marked URL sent the
 * marker back itself (prod review, 2026-11-18).
 *
 * So research takes nothing in with a marker: the addresses and text of
 * what it fetches, what providers answer, and the URLs it reads back from
 * its own earlier runs lose every `h` parameter, and every `/h/` path
 * prefix, whose value is a valid marker. A site's own `h` parameter or `/h/`
 * path, whose value is not one, stays.
 */

/** The edge's marker parameter (`MARKER_PARAMETER` in the edge's links.ts). */
const MARKER_PARAMETER = 'h';

/**
 * The path prefix a `'path'` host's links carry, as the published
 * `agentrail-edge` reads it back before the origin sees the request: the
 * first segment after `/h/`, taken off only when it is a valid marker (a
 * response marker or a link's lane, in any form `parseMarker` reads). The
 * same rule runs on every host, as the `h` pair's does: which hosts a
 * customer's edge marks lives in their own code, never in Argus.
 */
const PATH_MARKER = /^\/h\/([^/]+)/u;

/** Text that may hold a marked link; most documents hold none. */
const MAYBE_MARKED = /[?&]h=|\/h\//u;

/**
 * The links the edge marks, found as it finds them (`LINK` in the edge's
 * links.ts): a bare absolute link, or a Markdown link's target, each with
 * balanced parentheses one level deep. The edge writes every link it marks
 * back absolute, so a marked target is an absolute one; unlike a bare link,
 * its path may hold `'` or `]` (`[What's new](/blog/what's-new)`). General
 * link finders draw a link's edges for prose and disagree with the edge's:
 * linkify-it finds no link in a Markdown code span or after `_`, and keeps a
 * closing `**` in the query; linkifyjs runs an HTML attribute's link on into
 * `">`. A marker either keeps is one these would miss.
 */
const LINK =
  /(?<absolute>https?:\/\/(?:[^\s<>()"'`\]]|\([^\s<>()"'`\]]*\))+)|\]\((?<target>https?:\/\/(?:[^()\s]|\([^()\s]*\))+)(?=[)\s])/gu;

/** Punctuation that ends a sentence, not a bare link (`TRAILING` in the edge). */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?']);

/**
 * Where a bare link ends, before its sentence's punctuation. Counted from
 * the end, not with a regex anchored at it, which a page's long run of
 * punctuation would make quadratic.
 */
function linkEnd(link: string): number {
  let end = link.length;
  while (end > 0 && TRAILING.has(link.charAt(end - 1))) end -= 1;
  return end;
}

function isMarkerPair(pair: string): boolean {
  const [entry] = new URLSearchParams(pair);
  return (
    entry !== undefined &&
    entry[0] === MARKER_PARAMETER &&
    parseMarker(entry[1]).valid
  );
}

/** The path's `/h/<marker>` prefix, when its value is a valid marker. */
function markerPrefix(path: string): string | null {
  const match = PATH_MARKER.exec(path);
  return match?.[1] !== undefined && parseMarker(match[1]).valid
    ? match[0]
    : null;
}

/**
 * The URL without its edge markers: the `h` pairs, kept otherwise as
 * written, and the `/h/<marker>` path prefix, taken off as the edge takes it
 * off before the origin sees the request. A URL with no marker, or that is
 * not a URL, comes back as it was.
 */
export function withoutMarker(url: string): string {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  const pairs = parsed.search.slice(1).split('&');
  const kept = pairs.filter((pair) => !isMarkerPair(pair));
  const prefix = markerPrefix(parsed.pathname);
  if (kept.length === pairs.length && prefix === null) return url;
  if (kept.length !== pairs.length) parsed.search = kept.join('&');
  if (prefix !== null)
    parsed.pathname = parsed.pathname.slice(prefix.length) || '/';
  return parsed.href;
}

/**
 * Capture URLs without edge markers, one per address: two that differed
 * only by their markers are one page, asked as the first one's kind.
 */
export function unmarkedUrls(
  urls: readonly CaptureRequestUrl[],
): CaptureRequestUrl[] {
  const unique = new Map<string, CaptureRequestUrl>();
  for (const entry of urls) {
    const url = withoutMarker(entry.url);
    if (!unique.has(url)) unique.set(url, { ...entry, url });
  }
  return [...unique.values()];
}

/** The text with every link in it without its edge markers. */
export function textWithoutMarkers(text: string): string {
  if (!MAYBE_MARKED.test(text)) return text;
  return text.replace(
    LINK,
    (
      link: string,
      absolute: string | undefined,
      target: string | undefined,
    ) => {
      if (target !== undefined) return `](${withoutMarker(target)}`;
      const end = linkEnd(link);
      return `${withoutMarker(link.slice(0, end))}${link.slice(end)}`;
    },
  );
}

/**
 * An alternatives answer as research takes it in: each value's pages and
 * excerpts without edge markers (a cited page may be the company's own, whose links the edge
 * marked for research's visit). Two pages that differed only by their
 * markers are one page.
 */
export function alternativesWithoutMarkers(
  values: readonly AlternativeValue[],
): AlternativeValue[] {
  return values.map((value) => {
    const pages = new Map<string, string[]>();
    for (const source of value.sources) {
      const url = withoutMarker(source.url);
      pages.set(url, [
        ...(pages.get(url) ?? []),
        ...source.excerpts.map(textWithoutMarkers),
      ]);
    }
    return {
      ...value,
      page: value.page === null ? null : withoutMarker(value.page),
      sources: [...pages].map(([url, excerpts]) => ({ url, excerpts })),
    };
  });
}
