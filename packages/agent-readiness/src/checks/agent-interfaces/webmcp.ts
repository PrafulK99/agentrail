import {
  agentReadinessBrowserPayloadSchema,
  type Observation,
  type Assertion,
} from '@agentrail/readiness-contracts';
import { result } from '../api-auth/metadata.js';
import { parameterSchema } from './schema.js';
export function inspectWebMcp(o: Observation): Assertion[] {
  const parsed = agentReadinessBrowserPayloadSchema.safeParse(o.payload);
  if (!parsed.success)
    return [
      result('metadata-shape', 'webmcp.unsupported_capture', o),
      result('metadata-consistency', 'webmcp.unsupported_capture', o),
    ];
  const p = parsed.data;
  const rendered = p.variants.find((v) => v.mode === 'rendered');
  const available = o.state === 'complete' || o.state === 'truncated';
  const incomplete =
    !available ||
    p.webmcp.state !== 'supported' ||
    !rendered ||
    !rendered.structure.complete ||
    rendered.reasonCodes.length > 0;
  // Native definitions retain their own bounded fields. Their observed shape
  // can be validated without certifying an exhaustive registry or absent tools.
  const observedNative =
    available &&
    p.webmcp.state !== 'unsupported' &&
    p.webmcp.api === 'document.modelContext' &&
    p.tools.length > 0 &&
    !!rendered &&
    rendered.documentUrl === o.finalUrl &&
    rendered.status !== null &&
    rendered.status >= 200 &&
    rendered.status < 300;
  let shape: string | null =
      incomplete && !observedNative ? 'webmcp.incomplete_capture' : null,
    consistency: string | null = incomplete
      ? 'webmcp.incomplete_capture'
      : null;
  const definitions = [...p.tools, ...(rendered?.declarations ?? [])];
  if (!definitions.length) {
    shape = incomplete ? shape : 'metadata.absent';
    consistency = shape;
  }
  const retainedNames = new Set<string>();
  for (const declaration of rendered?.declarations ?? []) {
    if (!declaration.complete) {
      shape ??= 'webmcp.clipped_declaration';
      consistency ??= 'webmcp.clipped_declaration';
      continue;
    }
    if (
      !/^[A-Za-z0-9_.-]{1,128}$/.test(declaration.name) ||
      !declaration.description.trim()
    )
      shape = 'webmcp.invalid_definition';
    if (retainedNames.has(declaration.name))
      consistency = 'webmcp.invalid_duplicate_definition';
    retainedNames.add(declaration.name);
  }
  const toolNames = new Set<string>();
  for (const tool of p.tools) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(tool.name) || !tool.description.trim())
      shape = 'webmcp.invalid_definition';
    const schemaReason = parameterSchema(JSON.parse(tool.inputSchemaJson));
    if (schemaReason) shape = shape?.includes('invalid') ? shape : schemaReason;
    // Native tools and their raw form are two views of the same definition.
    if (toolNames.has(tool.name))
      consistency = 'webmcp.invalid_duplicate_definition';
    toolNames.add(tool.name);
  }
  return [
    result('metadata-shape', shape, o),
    result('metadata-consistency', consistency, o),
  ];
}
