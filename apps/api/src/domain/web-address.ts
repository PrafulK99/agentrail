/**
 * Web addresses as an agent's record holds them: in a fetch it made, a page
 * it was handed, a search's results or a command's output. Two readers of
 * those records need to say whether an address it fetched is one it had seen:
 * a leaderboard journey (`agent-journeys`) and a simulation run's journey.
 */

/** An address as two requests for one page compare: no scheme, case, fragment or trailing slash. */
export function comparable(address: string, base?: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address, base);
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const path = url.pathname.replace(/\/+$/u, '');
  return `${url.host.toLowerCase()}${path}${url.search}`;
}

/**
 * Every address a text names: absolute, markdown links and `href`s, each as
 * `comparable` has it. A relative one is resolved against the page the text
 * is, and is no address at all in a text that is not a page.
 */
export function linksOf(body: string, pageUrl?: string): Set<string> {
  const found = new Set<string>();
  const add = (raw: string) => {
    const key = comparable(raw, pageUrl);
    if (key !== undefined) found.add(key);
  };
  for (const match of body.matchAll(/https?:\/\/[^\s"'<>()[\]]+/gu))
    add(match[0]);
  for (const match of body.matchAll(/\]\(\s*<?([^)\s>]+)/gu))
    if (match[1] !== undefined) add(match[1]);
  for (const match of body.matchAll(/href\s*=\s*["']([^"']+)["']/giu))
    if (match[1] !== undefined) add(match[1]);
  return found;
}
