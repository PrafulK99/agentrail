/**
 * Color follows the slug, so a rename can change it. The five seeded slugs
 * have assigned tones. Any other slug takes one of three further tones so it
 * does not borrow a seeded color.
 */
const SEEDED = {
  intent_research: 'research',
  intent_implement: 'implement',
  stage_installation: 'installation',
  stage_integration: 'integration',
  stage_troubleshooting: 'troubleshooting',
} as const;

const ADDED = ['added-0', 'added-1', 'added-2'] as const;

export type TagTone =
  (typeof SEEDED)[keyof typeof SEEDED] | (typeof ADDED)[number];

/** The six swatches in the add and edit dialog, in palette order. */
export const tagSwatches = [
  'implement',
  'research',
  'installation',
  'integration',
  'troubleshooting',
  'added-0',
] as const satisfies readonly TagTone[];

export type TagSwatch = (typeof tagSwatches)[number];

export function swatchFor(tone: TagTone): TagSwatch {
  if (tone === 'added-1') return 'integration';
  if (tone === 'added-2') return 'installation';
  return tone;
}

// Own keys only: `in` would also match `constructor`, which is a valid slug.
function isSeeded(slug: string): slug is keyof typeof SEEDED {
  return Object.hasOwn(SEEDED, slug);
}

export function tagTone(slug: string): TagTone {
  if (isSeeded(slug)) return SEEDED[slug];
  let hash = 0;
  for (const char of slug) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return ADDED[hash % ADDED.length] ?? 'added-0';
}
