import { z } from 'zod';
import { collectMetadataHttp, companyMcpAddresses } from '../http-client.js';
import { collectMcpMetadata } from './mcp.js';
import { CaptureNotRecordedError } from '../errors.js';
import {
  captureId,
  type CollectionContext,
  type MetadataInput,
} from '../types.js';
export async function collectMetadata(
  input: MetadataInput,
  context: CollectionContext,
) {
  if (input.operation !== 'mcp.runtime')
    return collectMetadataHttp(input, context);
  // Runtime accepts an advertised closed operation, the handshake every scan
  // tries on its own entry address (url and context are that address), or
  // one with the company's own MCP addresses beside it.
  // The HTTP path validates all other metadata inputs; this path performs the
  // same structural admission.
  const parsed = z
    .object({
      operation: z.literal('mcp.runtime'),
      url: z.url({ protocol: /^https?$/ }).max(2048),
      surfaceIds: z.array(z.string().min(1)),
      sourceObservationId: z.string().min(1),
      contextUrl: z.url({ protocol: /^https?$/ }).max(2048),
      expectedIdentifier: z.null(),
      advertised: z.boolean(),
    })
    .strict()
    .refine(
      (i) =>
        i.advertised ||
        i.url === i.contextUrl ||
        companyMcpAddresses(i.contextUrl).includes(i.url),
    )
    .parse(input);
  const all = await collectMcpMetadata(parsed.url, context);
  const last = all.at(-1);
  if (!last)
    throw new CaptureNotRecordedError(
      'Reading MCP metadata failed: the handshake recorded no exchange',
    );
  return {
    ...last,
    kind: 'protocol' as const,
    id: captureId(
      context,
      JSON.stringify([
        last.id,
        parsed.sourceObservationId,
        parsed.contextUrl,
        parsed.surfaceIds,
      ]),
      1,
    ),
    surfaceIds: parsed.surfaceIds,
    payload: {
      ...(last.payload as object),
      metadata: {
        operation: parsed.operation,
        sourceObservationId: parsed.sourceObservationId,
        contextUrl: parsed.contextUrl,
        expectedIdentifier: null,
        advertised: parsed.advertised,
      },
    },
  };
}
