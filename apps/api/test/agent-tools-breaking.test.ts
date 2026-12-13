import { describe, expect, it } from 'vitest';

import {
  breakingChanges,
  undeclared,
  type CatalogEntry,
} from '../src/modules/agent-tools/breaking-changes.js';

function tool(
  inputSchema: Record<string, unknown>,
  overrides: Partial<CatalogEntry> = {},
): CatalogEntry {
  return {
    name: 'competitors_create',
    role: 'member',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      ...inputSchema,
    },
    ...overrides,
  };
}

const name = { type: 'string', minLength: 1, maxLength: 200 };
const kind = { type: 'string', enum: ['web', 'app'] };

describe('breaking changes to agent tools', () => {
  // Each row fails if someone stops counting that change as one that breaks a
  // call an agent already makes.
  it.each([
    ['a removed tool', [tool({})], [], 'was removed'],
    [
      'a removed input',
      [tool({ properties: { name } })],
      [tool({ properties: {} })],
      'input name was removed',
    ],
    [
      'a newly required input',
      [tool({ properties: { name } })],
      [tool({ properties: { name }, required: ['name'] })],
      'input name is now required',
    ],
    [
      'a changed type',
      [tool({ properties: { name } })],
      [tool({ properties: { name: { ...name, type: 'integer' } } })],
      'input name no longer accepts every type it did',
    ],
    [
      'an enum value dropped',
      [tool({ properties: { kind } })],
      [tool({ properties: { kind: { ...kind, enum: ['web'] } } })],
      'input kind no longer accepts "app"',
    ],
    [
      'a lower maximum',
      [tool({ properties: { name } })],
      [tool({ properties: { name: { ...name, maxLength: 100 } } })],
      'input name maxLength fell to 100',
    ],
    [
      'a new pattern',
      [tool({ properties: { name } })],
      [tool({ properties: { name: { ...name, pattern: '^[a-z]+$' } } })],
      'input name has a new pattern',
    ],
    [
      'a narrowed field inside a referenced definition',
      [
        tool({
          properties: { repo: { $ref: '#/$defs/Repo' } },
          $defs: { Repo: { type: 'object', properties: { name } } },
        }),
      ],
      [
        tool({
          properties: { repo: { $ref: '#/$defs/Repo' } },
          $defs: {
            Repo: { type: 'object', properties: { name }, required: ['name'] },
          },
        }),
      ],
      'input repo.name is now required',
    ],
    [
      'a form dropped from the alternatives',
      [tool({ properties: { name: { anyOf: [name, { type: 'null' }] } } })],
      [tool({ properties: { name: { anyOf: [name] } } })],
      'input name no longer accepts every form it did',
    ],
    [
      'a tool moved to the Admin role',
      [tool({})],
      [tool({}, { role: 'admin' })],
      'now needs the Admin role',
    ],
    [
      'a tool that left the read-only server',
      [tool({})],
      [tool({}, { annotations: { readOnlyHint: false } })],
      'is no longer read-only, so it left the read-only server',
    ],
  ] as const)('counts %s', (_case, base, head, change) => {
    expect(breakingChanges(base, head)).toEqual([
      { tool: 'competitors_create', change },
    ]);
  });

  // Fails if someone counts a change no existing call can fail on.
  it('lets a tool accept more without counting it', () => {
    const base = [
      tool({
        properties: { name, kind, note: { anyOf: [name, { type: 'null' }] } },
        required: ['name'],
      }),
    ];
    const head = [
      tool({
        properties: {
          name: { ...name, maxLength: 400 },
          kind: { ...kind, enum: ['web', 'app', 'api'] },
          aliases: { type: 'array', items: name },
          note: { anyOf: [{ ...name, maxLength: 400 }, { type: 'null' }] },
        },
      }),
      tool({}, { name: 'competitors_compare' }),
    ];

    expect(breakingChanges(base, head)).toEqual([]);
  });

  // Fails if someone follows a schema that refers to itself without noticing
  // it is already being compared: the comparison never ends.
  it('compares a schema that refers to itself', () => {
    const json = {
      anyOf: [
        { type: 'string' },
        { type: 'array', items: { $ref: '#/$defs/json' } },
        { type: 'object', additionalProperties: { $ref: '#/$defs/json' } },
      ],
    };
    const withValue = (value: Record<string, unknown>) =>
      tool({ properties: { value }, $defs: { json } });

    expect(
      breakingChanges(
        [withValue({ $ref: '#/$defs/json' })],
        [withValue({ $ref: '#/$defs/json' })],
      ),
    ).toEqual([]);
    expect(
      breakingChanges(
        [withValue({ $ref: '#/$defs/json' })],
        [withValue({ type: 'string' })],
      ),
    ).toEqual([
      {
        tool: 'competitors_create',
        change: 'input value no longer accepts every type it did',
      },
    ]);
  });

  // Fails if someone accepts a declaration that does not name the tool, or one
  // that is not marked breaking.
  it('needs an added "- Breaking:" line naming each tool', () => {
    const changes = [
      { tool: 'competitors_create', change: 'was removed' },
      { tool: 'topics_create', change: 'was removed' },
    ];

    expect(
      undeclared(changes, [
        '- Breaking: `competitors_create` was replaced by `competitors_add`.',
        '- `topics_create` now trims names.',
      ]),
    ).toEqual([{ tool: 'topics_create', change: 'was removed' }]);
  });
});
