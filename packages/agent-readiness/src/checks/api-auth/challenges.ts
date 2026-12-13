import { hasAgentReadinessCredentialQuery } from '@agentrail/readiness-contracts';
export interface MetadataChallenge {
  scheme: string;
  resourceMetadata: string | null;
}
export function parseMetadataChallenges(fields: readonly string[]): {
  challenges: MetadataChallenge[];
  complete: boolean;
} {
  const challenges: MetadataChallenge[] = [];
  let complete = true;
  for (const field of fields) {
    const parts: string[] = [];
    let part = '',
      quoted = false,
      escape = false;
    for (const c of field) {
      if (escape) {
        part += c;
        escape = false;
        continue;
      }
      if (c === '\\' && quoted) {
        part += c;
        escape = true;
        continue;
      }
      if (c === '"') quoted = !quoted;
      if (c === ',' && !quoted) {
        parts.push(part.trim());
        part = '';
      } else part += c;
    }
    parts.push(part.trim());
    if (quoted || escape) complete = false;
    let current: MetadataChallenge | null = null;
    const names = new Set<string>();
    for (let segment of parts) {
      const start = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)(?:\s+(.+))?$/.exec(segment);
      if (start && !/^\s*=/.test(start[2] ?? '')) {
        current = { scheme: start[1] ?? '', resourceMetadata: null };
        challenges.push(current);
        names.clear();
        segment = start[2] ?? '';
        if (!segment) continue;
      }
      const p =
        /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([!#$%&'*+.^_`|~0-9A-Za-z:/?-]+))$/.exec(
          segment,
        );
      if (!current || !p) {
        complete = false;
        continue;
      }
      const name = p[1]?.toLowerCase() ?? '',
        value = (p[2] ?? p[3] ?? '').replace(/\\(.)/g, '$1');
      if (names.has(name)) {
        complete = false;
        current.resourceMetadata = null;
        continue;
      }
      names.add(name);
      if (name === 'resource_metadata') {
        if (!URL.canParse(value)) {
          complete = false;
          continue;
        }
        const u = new URL(value);
        if (
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          u.hash ||
          hasAgentReadinessCredentialQuery(u) ||
          value.length > 2048
        ) {
          complete = false;
          continue;
        }
        current.resourceMetadata = value;
      } else if (
        !['realm', 'scope', 'error', 'error_description', 'error_uri'].includes(
          name,
        )
      )
        complete = false;
    }
  }
  return { challenges, complete };
}
