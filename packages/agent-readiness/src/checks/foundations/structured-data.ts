import { readabilityHeuristic, readJson } from './http.js';
export const structuredDataSubset = Object.freeze({
  version: 'schema.org-30.0-agentrail-subset-v2',
  contexts: [
    'https://schema.org',
    'http://schema.org',
    'https://schema.org/',
    'http://schema.org/',
  ],
  types: [
    'Thing',
    'Organization',
    'WebSite',
    'WebPage',
    'Article',
    'FAQPage',
    'BreadcrumbList',
  ],
  properties: [
    'name',
    'description',
    'url',
    'headline',
    'text',
    'image',
    'mainEntity',
    'itemListElement',
    'position',
    'item',
    'author',
    'publisher',
  ],
});
export function inspectStructuredData(
  text: string,
): 'complete' | 'invalid' | 'unsupported' | 'truncated' {
  if (text.length > readabilityHeuristic.parserCharacters) return 'truncated';
  const parsed = readJson(text);
  if (!parsed) return 'invalid';
  const input = parsed.value;
  if (!boundedJson(input)) return 'truncated';
  let nodes = 0;
  const flags = { unsupported: false, invalid: false, truncated: false };
  function visit(value: unknown, contextKnown: boolean, depth: number): void {
    if (
      ++nodes > readabilityHeuristic.parserNodes ||
      depth > readabilityHeuristic.parserDepth
    ) {
      flags.truncated = true;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, contextKnown, depth + 1);
      return;
    }
    if (!value || typeof value !== 'object') {
      flags.invalid = true;
      return;
    }
    const node = value as Record<string, unknown>;
    if ('@context' in node)
      contextKnown =
        typeof node['@context'] === 'string' &&
        structuredDataSubset.contexts.includes(node['@context']);
    if (!contextKnown) {
      flags.unsupported = true;
      return;
    }
    for (const [key, item] of Object.entries(node)) {
      if (key === '@context') continue;
      if (key === '@graph') {
        visit(item, contextKnown, depth + 1);
        continue;
      }
      if (key === '@id') {
        if (typeof item !== 'string') flags.invalid = true;
        continue;
      }
      const shape = propertyShape(key, item);
      if (shape === 'invalid') flags.invalid = true;
      if (shape === 'unsupported') flags.unsupported = true;
      if (key === '@type' || textProperties.has(key) || shape !== 'complete')
        continue;
      if (item && typeof item === 'object')
        visit(item, contextKnown, depth + 1);
    }
    if (!('@type' in node) && !('@graph' in node) && !('@id' in node))
      flags.unsupported = true;
  }
  visit(input, false, 0);
  return flags.truncated
    ? 'truncated'
    : flags.invalid
      ? 'invalid'
      : flags.unsupported
        ? 'unsupported'
        : 'complete';
}

function propertyShape(
  key: string,
  item: unknown,
): 'complete' | 'invalid' | 'unsupported' {
  if (key === '@type') {
    const types: unknown[] = Array.isArray(item) ? item : [item];
    if (!types.length || types.some((type) => typeof type !== 'string'))
      return 'invalid';
    return types.some(
      (type) => !structuredDataSubset.types.includes(String(type)),
    )
      ? 'unsupported'
      : 'complete';
  }
  if (!structuredDataSubset.properties.includes(key)) return 'unsupported';
  if (textProperties.has(key)) return textShape(item);
  if (key === 'url')
    return typeof item === 'string' && URL.canParse(item)
      ? 'complete'
      : 'invalid';
  if (key === 'position')
    return typeof item === 'number' && Number.isInteger(item) && item >= 1
      ? 'complete'
      : 'invalid';
  return 'complete';
}

const textProperties = new Set(['name', 'description', 'headline', 'text']);
function boundedJson(input: unknown): boolean {
  const pending = [{ value: input, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop();
    if (!current) break;
    if (
      ++nodes > readabilityHeuristic.parserNodes ||
      current.depth > readabilityHeuristic.parserDepth
    )
      return false;
    if (current.value && typeof current.value === 'object')
      for (const value of Object.values(current.value))
        pending.push({ value, depth: current.depth + 1 });
  }
  return true;
}
function textShape(item: unknown): 'complete' | 'invalid' | 'unsupported' {
  if (typeof item === 'string') return 'complete';
  if (Array.isArray(item)) {
    const states = item.map(textShape);
    return states.includes('invalid')
      ? 'invalid'
      : states.includes('unsupported')
        ? 'unsupported'
        : 'complete';
  }
  if (!item || typeof item !== 'object') return 'invalid';
  const value = item as Record<string, unknown>;
  if (!('@value' in value)) return 'unsupported';
  if (typeof value['@value'] !== 'string') return 'invalid';
  return Object.keys(value).length === 1 ? 'complete' : 'unsupported';
}
