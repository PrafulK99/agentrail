import { describe, expect, it } from 'vitest';
import {
  composeTagName,
  dialogGroups,
  groupsInUse,
  matchingGroup,
  sameTag,
  splitTagName,
  tagRow,
} from './model';

describe('tag names', () => {
  it('splits a group from the label and keeps a later colon', () => {
    expect(splitTagName('Intent: Research')).toEqual({
      group: 'Intent',
      label: 'Research',
    });
    expect(splitTagName('Stage: Installation: extra')).toEqual({
      group: 'Stage',
      label: 'Installation: extra',
    });
    expect(splitTagName('Ungrouped')).toEqual({
      group: undefined,
      label: 'Ungrouped',
    });
  });

  it('writes the name the list splits back apart', () => {
    expect(composeTagName(' Stage ', ' Migration ')).toBe('Stage: Migration');
  });

  it('treats a group that differs only in case as the one already there', () => {
    expect(matchingGroup(' stage ', ['Intent', 'Stage'])).toBe('Stage');
    expect(matchingGroup('Audience', ['Intent', 'Stage'])).toBeUndefined();
  });

  it('refuses a name whose slug is already a live tag, and not the tag being edited', () => {
    const tags = [
      { id: 'install', name: 'Stage: Installation' },
      { id: 'research', name: 'Intent: Research' },
    ];
    expect(sameTag('stage installation', tags, undefined)).toBe(true);
    expect(sameTag('Stage: Installation', tags, 'install')).toBe(false);
  });
});

describe('tag groups', () => {
  it('lists groups that are in use, with Intent and Stage ahead of the rest', () => {
    expect(
      groupsInUse([
        'Audience: Docs',
        'stage: Installation',
        'Intent: Research',
        'Ungrouped',
      ]),
    ).toEqual(['Intent', 'stage', 'Audience']);
  });

  it('keeps Intent and Stage as choices when no tag uses them yet', () => {
    expect(dialogGroups(['Audience: Docs'])).toEqual([
      'Intent',
      'Stage',
      'Audience',
    ]);
  });
});

describe('a tag row', () => {
  it('shows the usage the list route counted, zero included', () => {
    const now = Date.parse('2026-11-16T12:00:00.000Z');
    const listed = {
      id: '01a19fcb-d193-7fd5-9bf1-c4f61b880b52',
      slug: 'stage_installation',
      name: 'Stage: Installation',
    };
    expect(
      tagRow({ ...listed, asks: 0, runs: 0, lastRunAt: null }, now),
    ).toMatchObject({
      group: 'Stage',
      label: 'Installation',
      asks: 0,
      runs: 0,
      lastUsed: null,
      lastUsedMinutes: null,
    });
    expect(
      tagRow(
        { ...listed, asks: 2, runs: 3, lastRunAt: '2026-11-16T10:00:00.000Z' },
        now,
      ),
    ).toMatchObject({ asks: 2, runs: 3, lastUsedMinutes: 120 });
  });
});
