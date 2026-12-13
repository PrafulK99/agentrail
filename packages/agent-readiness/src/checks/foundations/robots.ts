import { readabilityHeuristic } from './http.js';
interface Rule {
  allow: boolean;
  path: string;
}
function robotsLine(raw: string): { name: string; value: string } | null {
  const line = raw.split('#')[0]?.trim() ?? '',
    colon = line.indexOf(':');
  if (colon < 0) return null;
  return {
    name: line.slice(0, colon).trim().toLowerCase(),
    value: line.slice(colon + 1).trim(),
  };
}
export function parseRobots(text: string) {
  const groups: { agents: string[]; rules: Rule[] }[] = [],
    sitemaps: string[] = [];
  if (
    new TextEncoder().encode(text).length >
    Math.max(512000, readabilityHeuristic.parserCharacters)
  )
    return { groups, sitemaps, complete: false };
  let group: { agents: string[]; rules: Rule[] } | undefined;
  let groupHasRules = false;
  for (const raw of text.replace(/^\uFEFF/u, '').split(/\r\n|\r|\n/u)) {
    const line = robotsLine(raw);
    if (!line) continue;
    const { name, value } = line;
    if (name === 'user-agent' && /^(?:[a-z_-]+|\*)$/iu.test(value)) {
      if (!group || groupHasRules) {
        group = { agents: [], rules: [] };
        groups.push(group);
        groupHasRules = false;
      }
      group.agents.push(value.toLowerCase());
    } else if (['allow', 'disallow'].includes(name) && group) {
      if (value === '' || value.startsWith('/')) groupHasRules = true;
      if (value.startsWith('/'))
        group.rules.push({ allow: name === 'allow', path: value });
    } else if (name === 'sitemap' && URL.canParse(value)) sitemaps.push(value);
  }
  return { groups, sitemaps, complete: true };
}
function octets(value: string): string {
  return [...value]
    .map((c) => ((c.codePointAt(0) ?? 0) > 127 ? encodeURIComponent(c) : c))
    .join('')
    .replace(/%([0-9a-f]{2})/giu, (_match: string, hex: string) => {
      const c = String.fromCharCode(Number.parseInt(hex, 16));
      return /^[a-z0-9._~-]$/iu.test(c) ? c : '%' + hex.toUpperCase();
    });
}
// Greedy glob matching, with an explicit shared operation ceiling for all rules.
export function robotsAllows(
  policy: ReturnType<typeof parseRobots>,
  token: string,
  path: string,
): boolean | null {
  if (!policy.complete) return null;
  const exact = policy.groups.filter((g) =>
    g.agents.includes(token.toLowerCase()),
  );
  const groups = exact.length
    ? exact
    : policy.groups.filter((g) => g.agents.includes('*'));
  let specificity = -1,
    allowed = true;
  const work = { operations: 0 };
  const target = octets(path);
  for (const rule of groups.flatMap((g) => g.rules)) {
    const pattern = octets(rule.path),
      end = pattern.endsWith('$'),
      body = (end ? pattern.slice(0, -1) : pattern) + (end ? '' : '*');
    const matches = matchesRobotsPattern(body, target, work);
    if (matches === null) return null;
    const size = (end ? pattern.slice(0, -1) : pattern)
      .replaceAll('*', '')
      .replace(/%[0-9A-F]{2}/gu, 'x').length;
    if (
      matches &&
      (size > specificity || (size === specificity && rule.allow))
    ) {
      specificity = size;
      allowed = rule.allow;
    }
  }
  return allowed;
}

function matchesRobotsPattern(
  body: string,
  target: string,
  work: { operations: number },
): boolean | null {
  let p = 0,
    t = 0,
    star = -1,
    backtrack = 0;
  while (t < target.length) {
    if (++work.operations > 100000) return null;
    if (body[p] === '*') {
      star = p++;
      backtrack = t;
    } else if (body[p] === target[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++backtrack;
    } else break;
  }
  while (body[p] === '*') p++;
  return t === target.length && p === body.length;
}
