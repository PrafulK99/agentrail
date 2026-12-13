import {
  attributeValueSchemas,
  brandAttributeSchema,
  brandVaultFactCreateRequestSchema,
  type BrandAttribute,
  type BrandVaultFact,
} from '@agentrail/contracts';
import { z } from 'zod';
import { vaultCopy as copy } from './copy';
export interface ValueField {
  key: string;
  optional: boolean;
  kind: 'text' | 'number' | 'boolean' | 'enum' | 'lines' | 'json';
  options: readonly string[];
}
export function valueFields(
  attribute: BrandAttribute,
  mode: string,
): ValueField[] {
  const schema = attributeValueSchemas[attribute];
  let shape: Record<string, z.ZodType>;
  if (attribute === 'operation')
    shape =
      mode === 'web'
        ? attributeValueSchemas.operation.options[1].shape
        : attributeValueSchemas.operation.options[0].shape;
  else if (attribute === 'transport')
    shape =
      mode === 'local'
        ? attributeValueSchemas.transport.options[1].shape
        : attributeValueSchemas.transport.options[0].shape;
  else if (schema instanceof z.ZodObject) shape = schema.shape;
  else throw new Error('Brand attribute has no form shape');
  return Object.entries(shape)
    .filter(([key]) => !(attribute === 'transport' && key === 'kind'))
    .map(([key, field]) => describeField(key, field));
}
function describeField(key: string, field: z.ZodType): ValueField {
  const optional = field instanceof z.ZodOptional;
  const schema = field instanceof z.ZodOptional ? field.unwrap() : field;
  const base = { key, optional, options: [] };
  if (schema instanceof z.ZodString) return { ...base, kind: 'text' };
  if (schema instanceof z.ZodNumber) return { ...base, kind: 'number' };
  if (schema instanceof z.ZodBoolean) return { ...base, kind: 'boolean' };
  if (schema instanceof z.ZodEnum)
    return { ...base, kind: 'enum', options: schema.options.map(String) };
  if (schema instanceof z.ZodArray) return { ...base, kind: 'lines' };
  if (schema instanceof z.ZodRecord || schema instanceof z.ZodUnion)
    return { ...base, kind: 'json' };
  throw new Error('Brand attribute field has no control');
}
export function initialFields(
  fact: BrandVaultFact | undefined,
): Record<string, string> {
  if (!fact) return {};
  return Object.fromEntries(
    Object.entries(fact.value).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? value
        : Array.isArray(value)
          ? z.array(z.string()).parse(value).join('\n')
          : JSON.stringify(value),
    ]),
  );
}
export function initialMode(fact: BrandVaultFact | undefined) {
  if (fact?.attribute === 'transport')
    return fact.value.kind === 'local' ? 'local' : 'remote';
  return fact?.attribute === 'operation' && 'page' in fact.value
    ? 'web'
    : 'operation';
}
export const factFormSchema = z
  .object({
    entityId: brandVaultFactCreateRequestSchema.shape.entityId,
    // Any attribute: the form also edits an existing fact. The add request
    // refuses what a person may not add.
    attribute: brandAttributeSchema,
    fields: z.record(z.string(), z.string().optional()),
    mode: z.string(),
    linkedEntityId: z.string(),
  })
  .transform((input, context) => {
    const value: BrandVaultFact['value'] = {};
    let invalid = false;
    for (const field of valueFields(input.attribute, input.mode)) {
      const raw = input.fields[field.key] ?? '';
      if (field.optional && raw === '') continue;
      const decoded = decodeValue(field, raw);
      if (!decoded.success) {
        context.addIssue({
          code: 'custom',
          path: ['fields', field.key],
          message: field.kind === 'json' ? copy.invalidJson : copy.invalidValue,
        });
        invalid = true;
        continue;
      }
      value[field.key] = decoded.value;
    }
    if (input.attribute === 'transport') value.kind = input.mode;
    const checked = attributeValueSchemas[input.attribute].safeParse(value);
    if (!checked.success) {
      for (const issue of checked.error.issues)
        context.addIssue({
          code: 'custom',
          path: ['fields', ...issue.path],
          message: copy.invalidValue,
        });
      return z.NEVER;
    }
    if (invalid) return z.NEVER;
    return {
      entityId: input.entityId,
      attribute: input.attribute,
      value,
      linkedEntityId: input.linkedEntityId,
    };
  });
function decodeValue(
  field: ValueField,
  raw: string,
):
  | { success: true; value: BrandVaultFact['value'][string] }
  | { success: false } {
  if (field.kind === 'boolean')
    return raw === 'true' || raw === 'false'
      ? { success: true, value: raw === 'true' }
      : { success: false };
  if (field.kind === 'number')
    return raw !== '' && Number.isFinite(Number(raw))
      ? { success: true, value: Number(raw) }
      : { success: false };
  if (field.kind === 'lines') return { success: true, value: raw.split('\n') };
  if (field.kind !== 'json') return { success: true, value: raw };
  try {
    const parsed = z.json().safeParse(JSON.parse(raw));
    return parsed.success
      ? { success: true, value: parsed.data }
      : { success: false };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { success: false };
  }
}
