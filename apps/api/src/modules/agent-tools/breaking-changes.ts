import { InvariantViolationError } from '../../errors/invariant-violation-error.js';

/**
 * What in a catalog change breaks an agent already using a tool:
 * comparing the committed snapshot on a pull request's base with its own.
 * A breaking change must be declared in `agentrail/apps/api/agent-tools-changes.md`;
 * `src/cli/agent-tools-breaking.ts` runs this in CI and fails on one that is
 * not.
 *
 * Breaking is anything a call that worked before can now fail on: the tool is
 * gone, an input it sent is gone or refused, an input it left out is now
 * required, or the tool moved to a role or a server the caller may not have.
 */

type JsonSchema = Readonly<Record<string, unknown>>;

/** A tool as `agentrail/apps/api/agent-tools.json` records it. */
export interface CatalogEntry {
  readonly name: string;
  readonly role: string;
  readonly annotations: { readonly readOnlyHint?: boolean };
  readonly inputSchema: JsonSchema;
}

export interface BreakingChange {
  readonly tool: string;
  readonly change: string;
}

const LOWER_BOUNDS = [
  'minimum',
  'exclusiveMinimum',
  'minLength',
  'minItems',
] as const;
const UPPER_BOUNDS = [
  'maximum',
  'exclusiveMaximum',
  'maxLength',
  'maxItems',
] as const;

function typesOf(schema: JsonSchema): readonly string[] | undefined {
  const type = schema.type;
  if (type === undefined) return undefined;
  return Array.isArray(type) ? (type as string[]) : [type as string];
}

function numberAt(schema: JsonSchema, key: string): number | undefined {
  const value = schema[key];
  return typeof value === 'number' ? value : undefined;
}

function propertiesOf(
  schema: JsonSchema,
): Readonly<Record<string, JsonSchema>> {
  return (schema.properties ?? {}) as Record<string, JsonSchema>;
}

function requiredOf(schema: JsonSchema): readonly string[] {
  return (schema.required ?? []) as string[];
}

/** The schema a `$ref` into the root's `$defs` names, or the schema itself. */
function resolved(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = schema.$ref;
  if (typeof ref !== 'string') return schema;
  const name = ref.replace(/^#\/\$defs\//u, '');
  const target = (root.$defs as Record<string, JsonSchema> | undefined)?.[name];
  if (!target)
    throw new InvariantViolationError(
      `Unresolvable $ref ${ref} in the catalog`,
    );
  return target;
}

interface Comparison {
  readonly baseRoot: JsonSchema;
  readonly headRoot: JsonSchema;
  readonly found: string[];
  /** The `$ref` pairs being compared now, so a schema that refers to itself ends. */
  readonly comparing: Set<string>;
}

/** Types, enumerated values and a constant: what values are accepted. */
function narrowedValues(base: JsonSchema, head: JsonSchema): string[] {
  const found: string[] = [];
  const baseTypes = typesOf(base);
  const headTypes = typesOf(head);
  if (
    headTypes &&
    (!baseTypes || baseTypes.some((type) => !headTypes.includes(type)))
  ) {
    found.push('no longer accepts every type it did');
  }
  if (Array.isArray(head.enum)) {
    const allowed = head.enum as unknown[];
    if (Array.isArray(base.enum)) {
      for (const value of (base.enum as unknown[]).filter(
        (one) => !allowed.includes(one),
      )) {
        found.push(`no longer accepts ${JSON.stringify(value)}`);
      }
    } else {
      found.push('is now limited to a set of values');
    }
  }
  if (
    'const' in head &&
    JSON.stringify(head.const) !== JSON.stringify(base.const)
  ) {
    found.push('is now limited to one value');
  }
  return found;
}

/** Lengths, sizes and ranges, a pattern and a format. */
function narrowedBounds(base: JsonSchema, head: JsonSchema): string[] {
  const found: string[] = [];
  for (const key of LOWER_BOUNDS) {
    const after = numberAt(head, key);
    const before = numberAt(base, key);
    if (after !== undefined && (before === undefined || after > before)) {
      found.push(`${key} rose to ${String(after)}`);
    }
  }
  for (const key of UPPER_BOUNDS) {
    const after = numberAt(head, key);
    const before = numberAt(base, key);
    if (after !== undefined && (before === undefined || after < before)) {
      found.push(`${key} fell to ${String(after)}`);
    }
  }
  for (const key of ['pattern', 'format'] as const) {
    if (head[key] !== undefined && head[key] !== base[key]) {
      found.push(`has a new ${key}`);
    }
  }
  return found;
}

/**
 * Alternatives: each form the base accepted must still be accepted whole by
 * one of the forms now, which may accept more than it did.
 */
function narrowedForms(
  base: JsonSchema,
  head: JsonSchema,
  comparison: Comparison,
): string[] {
  if (!Array.isArray(head.anyOf)) return [];
  const options = head.anyOf as JsonSchema[];
  const before = Array.isArray(base.anyOf)
    ? (base.anyOf as JsonSchema[])
    : [base];
  const kept = (form: JsonSchema) =>
    options.some((option) => {
      const found: string[] = [];
      compareSchema(form, option, '', { ...comparison, found });
      return found.length === 0;
    });
  return before.every(kept) ? [] : ['no longer accepts every form it did'];
}

function compareSchema(
  baseSchema: JsonSchema,
  headSchema: JsonSchema,
  at: string,
  comparison: Comparison,
): void {
  // A pair already being compared further up adds nothing it won't find there.
  const pair =
    typeof baseSchema.$ref === 'string' && typeof headSchema.$ref === 'string'
      ? `${baseSchema.$ref} ${headSchema.$ref}`
      : undefined;
  if (pair !== undefined) {
    if (comparison.comparing.has(pair)) return;
    comparison.comparing.add(pair);
  }
  const base = resolved(baseSchema, comparison.baseRoot);
  const head = resolved(headSchema, comparison.headRoot);
  for (const change of [
    ...narrowedValues(base, head),
    ...narrowedBounds(base, head),
    ...narrowedForms(base, head, comparison),
  ]) {
    comparison.found.push(`input ${at} ${change}`);
  }

  if (base.items && head.items) {
    compareSchema(
      base.items as JsonSchema,
      head.items as JsonSchema,
      `${at}[]`,
      comparison,
    );
  }
  compareObject(base, head, at, comparison);
  if (pair !== undefined) comparison.comparing.delete(pair);
}

function compareObject(
  base: JsonSchema,
  head: JsonSchema,
  at: string,
  comparison: Comparison,
): void {
  const baseProperties = propertiesOf(base);
  const headProperties = propertiesOf(head);
  const where = (name: string) => (at ? `${at}.${name}` : name);
  for (const [name, schema] of Object.entries(baseProperties)) {
    const after = headProperties[name];
    if (after === undefined) {
      comparison.found.push(`input ${where(name)} was removed`);
    } else {
      compareSchema(schema, after, where(name), comparison);
    }
  }
  const required = requiredOf(base);
  for (const name of requiredOf(head).filter(
    (one) => !required.includes(one),
  )) {
    comparison.found.push(`input ${where(name)} is now required`);
  }
  if (
    base.additionalProperties !== false &&
    head.additionalProperties === false
  ) {
    comparison.found.push(
      `${at ? `input ${at}` : 'the input'} now refuses fields it does not name`,
    );
  }
}

/** Every breaking change from `base` to `head`, by tool. */
export function breakingChanges(
  base: readonly CatalogEntry[],
  head: readonly CatalogEntry[],
): BreakingChange[] {
  const headByName = new Map(head.map((tool) => [tool.name, tool]));
  return base.flatMap((before) => {
    const after = headByName.get(before.name);
    if (!after) return [{ tool: before.name, change: 'was removed' }];
    const found: string[] = [];
    if (before.role !== 'admin' && after.role === 'admin') {
      found.push('now needs the Admin role');
    }
    if (before.annotations.readOnlyHint && !after.annotations.readOnlyHint) {
      found.push('is no longer read-only, so it left the read-only server');
    }
    compareObject(before.inputSchema, after.inputSchema, '', {
      baseRoot: before.inputSchema,
      headRoot: after.inputSchema,
      found,
      comparing: new Set(),
    });
    return found.map((change) => ({ tool: before.name, change }));
  });
}

/**
 * The changes no added release-note line declares: a line starting
 * `- Breaking:` that names the tool in backticks.
 */
export function undeclared(
  changes: readonly BreakingChange[],
  addedNoteLines: readonly string[],
): BreakingChange[] {
  const declarations = addedNoteLines.filter((line) =>
    line.trimStart().startsWith('- Breaking:'),
  );
  return changes.filter(
    (change) =>
      !declarations.some((line) => line.includes(`\`${change.tool}\``)),
  );
}
