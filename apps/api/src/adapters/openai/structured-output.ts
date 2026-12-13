import traverse from 'json-schema-traverse';

/**
 * An answer's JSON Schema as OpenAI's strict structured output takes it (its
 * "Supported schemas", read 2026-11-09): without the `$schema` line, with
 * every `oneOf` as `anyOf` (strict mode composes with `anyOf` only), and
 * without `minLength`, which strict mode does not take; the question's own
 * reader still refuses an empty string. Strict mode also needs every object
 * closed and every field required: a schema that breaks either is OpenAI's
 * 400, never rewritten here, since an optional field made required would
 * change what an answer means. The question's own schema is left untouched.
 */
export function openAiAnswerSchema(
  schema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = structuredClone(schema);
  delete copy.$schema;
  traverse(copy, {
    cb: (node: Record<string, unknown>) => {
      delete node.minLength;
      if (node.oneOf === undefined) return;
      node.anyOf = node.oneOf;
      delete node.oneOf;
    },
  });
  return copy;
}
