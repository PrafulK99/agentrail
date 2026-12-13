import { tagSlug } from '@agentrail/contracts';

export type RepositorySort = 'name' | 'state' | 'framework' | 'prepared';

export type RepositoryState = 'ready' | 'preparing' | 'failed';

export type StackDescription = {
  id: string;
  label: string;
  domain: string | undefined;
  text: string;
};

export type TagSource = {
  id: string;
  name: string;
  slug: string;
};

export type ShownTag = {
  key: string;
  label: string;
  slug: string;
};

const KNOWN_STACKS = [
  {
    id: 'nextjs',
    label: 'Next.js',
    domain: 'nextjs.org',
    matches: (value: string) => /next\.?js/i.test(value),
  },
  {
    id: 'django',
    label: 'Django',
    domain: 'djangoproject.com',
    matches: (value: string) => /django/i.test(value),
  },
  {
    id: 'rails',
    label: 'Rails',
    domain: 'rubyonrails.org',
    matches: (value: string) => /rails|ruby/i.test(value),
  },
  {
    id: 'go',
    label: 'Go',
    domain: 'go.dev',
    matches: (value: string) => /^(go|gin)$/i.test(value.trim()),
  },
  {
    id: 'rust',
    label: 'Rust',
    domain: 'rust-lang.org',
    matches: (value: string) => /rust|axum/i.test(value),
  },
] as const;

const FRAMEWORK_LABELS: Readonly<Record<string, string>> = {
  nextjs: 'Next.js',
  'next.js': 'Next.js',
  react: 'React',
  tailwind: 'Tailwind CSS',
  tailwindcss: 'Tailwind CSS',
  'tailwind css': 'Tailwind CSS',
  django: 'Django',
  rails: 'Ruby on Rails',
  ruby: 'Ruby',
  'ruby on rails': 'Ruby on Rails',
  go: 'Go',
  gin: 'Gin',
  rust: 'Rust',
  axum: 'axum',
};

const FRAMEWORK_DOMAINS: Readonly<Record<string, string>> = {
  nextjs: 'nextjs.org',
  'next.js': 'nextjs.org',
  react: 'react.dev',
  tailwind: 'tailwindcss.com',
  tailwindcss: 'tailwindcss.com',
  'tailwind css': 'tailwindcss.com',
  django: 'djangoproject.com',
  rails: 'rubyonrails.org',
  ruby: 'ruby-lang.org',
  'ruby on rails': 'rubyonrails.org',
  go: 'go.dev',
  gin: 'gin-gonic.com',
  rust: 'rust-lang.org',
};

const STATE_RANK: Readonly<Record<RepositoryState, number>> = {
  failed: 0,
  preparing: 1,
  ready: 2,
};

const STACK_ORDER = ['nextjs', 'django', 'rails', 'go', 'rust'] as const;

export type FrameworkMark = {
  label: string;
  domain: string | undefined;
};

export function frameworkLabel(value: string) {
  const trimmed = value.trim();
  return FRAMEWORK_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

/** One icon per framework. An unknown name keeps its label and no logo. */
export function stackMarks(frameworks: readonly string[]): FrameworkMark[] {
  return frameworks.flatMap((value) => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return [];
    const key = trimmed.toLowerCase();
    return [
      {
        label: FRAMEWORK_LABELS[key] ?? trimmed,
        domain: FRAMEWORK_DOMAINS[key],
      },
    ];
  });
}

export function describeStack(frameworks: readonly string[]): StackDescription {
  const text = frameworks.map(frameworkLabel).join(', ');
  for (const framework of frameworks) {
    const known = KNOWN_STACKS.find((stack) => stack.matches(framework));
    if (known) {
      return { id: known.id, label: known.label, domain: known.domain, text };
    }
  }
  const first = frameworks[0]?.trim() ?? '';
  const id = first.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'other';
  return {
    id,
    label: first.length > 0 ? frameworkLabel(first) : 'Other',
    domain: undefined,
    text,
  };
}

export type SortableRepository = {
  name: string;
  stackLabel: string;
  state: RepositoryState;
};

export function sortRepositories<T extends SortableRepository>(
  rows: readonly T[],
  sort: RepositorySort,
): T[] {
  const sorted = [...rows];
  sorted.sort((left, right) => compareRepositories(left, right, sort));
  return sorted;
}

export function filterByStack<T extends { stackId: string }>(
  rows: readonly T[],
  stackId: string | undefined,
): T[] {
  if (stackId === undefined) return [...rows];
  return rows.filter((row) => row.stackId === stackId);
}

export function compareStackIds(left: string, right: string) {
  return stackRank(left) - stackRank(right);
}

export function assignedTagIds(
  starterTags: readonly string[],
  tags: readonly TagSource[],
) {
  return tags
    .filter((tag) => starterTags.some((starter) => covers(tag, starter)))
    .map((tag) => tag.id);
}

/** Chosen ids replace the starter's own tags. An empty choice shows no tags. */
export function displayTags(
  starterTags: readonly string[],
  tags: readonly TagSource[],
  chosenIds: readonly string[] | undefined,
): ShownTag[] {
  if (chosenIds) return chosenTags(chosenIds, tags);
  const matched = tags.filter((tag) =>
    starterTags.some((starter) => covers(tag, starter)),
  );
  const leftovers = starterTags.filter(
    (starter) =>
      starter.trim().length > 0 && !matched.some((tag) => covers(tag, starter)),
  );
  return [...matched.map(shownTag), ...leftovers.map(rawTag)];
}

export function tagLabel(name: string) {
  const index = name.indexOf(': ');
  if (index <= 0) return name.trim();
  const label = name.slice(index + 2).trim();
  return label.length > 0 ? label : name.trim();
}

function stackRank(id: string) {
  const index = STACK_ORDER.findIndex((stack) => stack === id);
  return index === -1 ? STACK_ORDER.length : index;
}

function compareRepositories(
  left: SortableRepository,
  right: SortableRepository,
  sort: RepositorySort,
) {
  if (sort === 'state') {
    return (
      STATE_RANK[left.state] - STATE_RANK[right.state] ||
      left.name.localeCompare(right.name)
    );
  }
  if (sort === 'framework') {
    return (
      left.stackLabel.localeCompare(right.stackLabel) ||
      left.name.localeCompare(right.name)
    );
  }
  // Last prepared has no timestamp on the catalogue, so it follows the name.
  return left.name.localeCompare(right.name);
}

function covers(tag: TagSource, starterTag: string) {
  const wanted = starterTag.trim().toLowerCase();
  if (wanted.length === 0) return false;
  if (tag.slug === wanted || tag.slug === tagSlug(starterTag)) return true;
  if (tag.name.trim().toLowerCase() === wanted) return true;
  return tagLabel(tag.name).toLowerCase() === wanted;
}

function chosenTags(
  chosenIds: readonly string[],
  tags: readonly TagSource[],
): ShownTag[] {
  return chosenIds.flatMap((id) => {
    const tag = tags.find((item) => item.id === id);
    return tag ? [shownTag(tag)] : [];
  });
}

function shownTag(tag: TagSource): ShownTag {
  return { key: tag.id, label: tagLabel(tag.name), slug: tag.slug };
}

function rawTag(value: string): ShownTag {
  const label = value.trim();
  return { key: `raw:${label}`, label, slug: tagSlug(label) ?? 'tag' };
}
