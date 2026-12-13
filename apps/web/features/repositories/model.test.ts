import { describe, expect, it } from 'vitest';
import {
  assignedTagIds,
  describeStack,
  stackMarks,
  displayTags,
  filterByStack,
  sortRepositories,
  type SortableRepository,
} from './model';

const rows = [
  { name: 'Shelfwise', stackId: 'rust', stackLabel: 'Rust', state: 'ready' },
  { name: 'Tally', stackId: 'django', stackLabel: 'Django', state: 'failed' },
  { name: 'Kanbo', stackId: 'go', stackLabel: 'Go', state: 'preparing' },
] as const satisfies readonly (SortableRepository & { stackId: string })[];

describe('repository list', () => {
  it('sorts by name, and puts a failed repository ahead of one still preparing', () => {
    expect(sortRepositories(rows, 'name').map((row) => row.name)).toEqual([
      'Kanbo',
      'Shelfwise',
      'Tally',
    ]);
    expect(sortRepositories(rows, 'state').map((row) => row.name)).toEqual([
      'Tally',
      'Kanbo',
      'Shelfwise',
    ]);
    expect(sortRepositories(rows, 'framework').map((row) => row.name)).toEqual([
      'Tally',
      'Kanbo',
      'Shelfwise',
    ]);
    expect(sortRepositories(rows, 'prepared').map((row) => row.name)).toEqual([
      'Kanbo',
      'Shelfwise',
      'Tally',
    ]);
  });

  it('keeps only the selected stack', () => {
    expect(filterByStack(rows, 'django').map((row) => row.name)).toEqual([
      'Tally',
    ]);
    expect(filterByStack(rows, undefined)).toHaveLength(3);
  });

  it('names a known stack and the frameworks beside it', () => {
    expect(describeStack(['nextjs', 'react', 'tailwind'])).toEqual({
      id: 'nextjs',
      label: 'Next.js',
      domain: 'nextjs.org',
      text: 'Next.js, React, Tailwind CSS',
    });
    expect(describeStack(['rails']).text).toBe('Ruby on Rails');
    expect(describeStack(['gin']).id).toBe('go');
  });

  it('gives each framework its own mark', () => {
    expect(stackMarks(['nextjs', 'react', 'tailwind', 'mystery'])).toEqual([
      { label: 'Next.js', domain: 'nextjs.org' },
      { label: 'React', domain: 'react.dev' },
      { label: 'Tailwind CSS', domain: 'tailwindcss.com' },
      { label: 'mystery', domain: undefined },
    ]);
  });
});

const installation = {
  id: 'tag-installation',
  name: 'Stage: Installation',
  slug: 'stage_installation',
};

describe('repository tags', () => {
  it('matches a starter tag to the workspace tag it names', () => {
    expect(assignedTagIds(['Installation'], [installation])).toEqual([
      installation.id,
    ]);
    expect(assignedTagIds(['starter'], [installation])).toEqual([]);
  });

  it('shows a starter tag the workspace does not have, and a saved choice instead of it', () => {
    expect(displayTags(['starter'], [installation], undefined)).toEqual([
      { key: 'raw:starter', label: 'starter', slug: 'starter' },
    ]);
    expect(displayTags(['starter'], [installation], [installation.id])).toEqual(
      [
        {
          key: installation.id,
          label: 'Installation',
          slug: installation.slug,
        },
      ],
    );
    expect(displayTags(['starter'], [installation], [])).toEqual([]);
  });
});
