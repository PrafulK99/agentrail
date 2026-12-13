import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import { parseDocument as parseYaml } from 'yaml';
import { parseMarkdown } from '../foundations/markdown.js';
import {
  body,
  decodeComponent,
  unavailable,
  successful,
} from '../foundations/http.js';
import { object, result, metadata } from '../api-auth/metadata.js';
/**
 * A skill's frontmatter as the Agent Skills specification defines it, or null
 * when it is not that: a YAML error, an alias (refused), or a name or
 * description outside the specification's shape.
 */
function frontmatter(yaml: string): { name: string } | null {
  const doc = parseYaml(yaml, { schema: 'core', uniqueKeys: true });
  if (doc.errors.length) return null;
  let v: unknown;
  try {
    v = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    // The yaml library's words for an alias.
    if (error instanceof ReferenceError) return null;
    throw error;
  }
  return object(v) &&
    typeof v.name === 'string' &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v.name) &&
    v.name.length <= 64 &&
    typeof v.description === 'string' &&
    !!v.description.trim() &&
    v.description.length <= 1024
    ? { name: v.name }
    : null;
}
export function inspectAgentSkill(o: Observation): Assertion[] {
  let reason = unavailable(o),
    consistency: string | null = null;
  if (!reason && !successful(o))
    reason = metadata(o)?.advertised
      ? 'metadata.http_failure'
      : 'metadata.absent';
  if (!reason) {
    const text = body(o);
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    const skill = match && frontmatter(match[1] ?? '');
    if (!match || !skill) reason = 'skill.invalid_frontmatter';
    else {
      // The skill lives in a folder named after it.
      const folder = decodeComponent(
        new URL(o.finalUrl).pathname.split('/').at(-2) ?? '',
      );
      if (folder !== skill.name) consistency = 'skill.package_name_mismatch';
      const parsed = parseMarkdown(text.slice(match[0].length));
      if (!parsed.complete) consistency ??= 'skill.parser_limit';
      for (const link of parsed.links) {
        if (/^[a-zA-Z][\w+.-]*:/.test(link) || link.startsWith('#')) continue;
        const path = decodeComponent(link.split(/[?#]/)[0] ?? '');
        if (
          path === null ||
          path.startsWith('/') ||
          path.includes('\\') ||
          path.split('/').some((s) => s === '..' || s === '.') ||
          path.split('/').length > 2
        )
          consistency = 'skill.invalid_package_reference';
      }
    }
  }
  return [
    result('metadata-shape', reason, o),
    result('metadata-consistency', reason ?? consistency, o),
  ];
}
