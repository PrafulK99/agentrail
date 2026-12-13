import traverse from 'json-schema-traverse';

/**
 * An answer's JSON Schema as Anthropic's structured output takes it
 * (P1, HTTP 400 on each refused shape): without the `$schema` line, and with
 * every `oneOf` as `anyOf`, which Anthropic accepts. A discriminated union's
 * branches are told apart by their literal `kind`, so the two say the same.
 * The question's own schema is left untouched.
 */
export function anthropicAnswerSchema(
  schema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = structuredClone(schema);
  delete copy.$schema;
  traverse(copy, {
    cb: (node: Record<string, unknown>) => {
      if (node.oneOf === undefined) return;
      node.anyOf = node.oneOf;
      delete node.oneOf;
    },
  });
  return copy;
}
