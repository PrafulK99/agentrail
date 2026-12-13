import { tagSlug, type TagListItem } from '@agentrail/contracts';

export type { TagSort } from '@agentrail/contracts';
import { timeAgo } from '../executions/format';
import type { TagRow } from './tag-table';

const SEPARATOR = ': ';
const PREFERRED_GROUPS = ['Intent', 'Stage'] as const;

export type TagParts = {
  group: string | undefined;
  label: string;
};

export function splitTagName(name: string): TagParts {
  const index = name.indexOf(SEPARATOR);
  if (index <= 0) return { group: undefined, label: name };
  const group = name.slice(0, index).trim();
  const label = name.slice(index + SEPARATOR.length).trim();
  if (group.length === 0 || label.length === 0) {
    return { group: undefined, label: name };
  }
  return { group, label };
}

export function composeTagName(group: string, label: string) {
  return `${group.trim()}: ${label.trim()}`;
}

export function tagDisplayName(name: string) {
  const parts = splitTagName(name);
  return parts.group === undefined
    ? parts.label
    : composeTagName(parts.group, parts.label);
}

/** Groups that already label a tag, Intent and Stage first. */
export function groupsInUse(names: readonly string[]) {
  const present = groupMap(names);
  const head = PREFERRED_GROUPS.flatMap((name) => {
    const stored = present.get(name.toLowerCase());
    return stored === undefined ? [] : [stored];
  });
  const rest = [...present.entries()]
    .filter(([key]) => key !== 'intent' && key !== 'stage')
    .map(([, name]) => name)
    .sort((left, right) => left.localeCompare(right));
  return [...head, ...rest];
}

/** Choices in the add dialog. Intent and Stage stay available when unused. */
export function dialogGroups(names: readonly string[]) {
  const present = groupMap(names);
  const head = PREFERRED_GROUPS.map(
    (name) => present.get(name.toLowerCase()) ?? name,
  );
  const rest = [...present.entries()]
    .filter(([key]) => key !== 'intent' && key !== 'stage')
    .map(([, name]) => name)
    .sort((left, right) => left.localeCompare(right));
  return [...head, ...rest];
}

export function matchingGroup(typed: string, groups: readonly string[]) {
  const key = typed.trim().toLowerCase();
  if (key.length === 0) return undefined;
  return groups.find((group) => group.toLowerCase() === key);
}

export function sameTag(
  name: string,
  tags: readonly { id: string; name: string }[],
  exceptId: string | undefined,
) {
  const slug = tagSlug(name);
  if (slug === undefined) return false;
  return tags.some((tag) => tag.id !== exceptId && tagSlug(tag.name) === slug);
}

function groupMap(names: readonly string[]) {
  const present = new Map<string, string>();
  for (const name of names) {
    const group = splitTagName(name).group;
    if (group === undefined) continue;
    const key = group.toLowerCase();
    if (!present.has(key)) present.set(key, group);
  }
  return present;
}

// Usage is what the list route counted: the live asks that carry the tag,
// the runs launched from one, and when the latest of those runs launched.
export function tagRow(tag: TagListItem, now: number): TagRow {
  const parts = splitTagName(tag.name);
  return {
    tag,
    group: parts.group,
    label: parts.label,
    asks: tag.asks,
    runs: tag.runs,
    lastUsed: tag.lastRunAt === null ? null : timeAgo(tag.lastRunAt, now),
    lastUsedMinutes:
      tag.lastRunAt === null
        ? null
        : Math.max(0, (now - Date.parse(tag.lastRunAt)) / 60_000),
  };
}
