import { z } from 'zod';

const url = z.url({ protocol: /^https?$/ }).max(2048);
const reason = z.string().min(1);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const agentReadinessBrowserStructureSchema = z
  .object({
    text: z.string(),
    headings: z.array(z.string()),
    landmarks: z.number().int().nonnegative(),
    controls: z.array(z.string()),
    complete: z.boolean(),
  })
  .strict();
/** One node of Chrome's accessibility tree, as Chrome reported it. */
export const agentReadinessAccessibilityNodeSchema = z
  .object({
    nodeId: z.string(),
    parentId: z.string().nullable(),
    role: z.string(),
    name: z.string(),
    description: z.string(),
    ignored: z.boolean(),
    properties: z.array(
      z.object({ name: z.string(), value: z.string() }).strict(),
    ),
  })
  .strict();
export type AgentReadinessAccessibilityNode = z.infer<
  typeof agentReadinessAccessibilityNodeSchema
>;
export const agentReadinessBrowserToolSchema = z
  .object({
    name: z.string().min(1),
    description: z.string(),
    // Chrome 153 native getTools returns JSON text, not a caller-owned object.
    inputSchemaJson: z.string().refine((value) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch (error) {
        if (error instanceof SyntaxError) return false;
        throw error;
      }
      return (
        parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      );
    }, 'Expected JSON object text'),
    // Chrome reports an opaque origin as the text "null" (the HTML spec's
    // serialization). A page that registers its tools in its own window can
    // still have Chrome report "null" for each.
    origin: z.union([url, z.literal('null')]),
    active: z.boolean(),
    // The hints getTools() reports (WebMCP's ToolAnnotations): null when the
    // tool registered none. Absent on captures made before they were kept,
    // which are read again, so absent means "not recorded", never "none".
    annotations: z
      .object({
        readOnlyHint: z.boolean().optional(),
        untrustedContentHint: z.boolean().optional(),
        consequentialHint: z.boolean().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export const agentReadinessBrowserPayloadSchema = z
  .object({
    schemaVersion: z.literal(2),
    profile: z.literal('agentrail-cft-153.0.8010.36-linux64-v1'),
    browserVersion: z.string().max(64).nullable(),
    // Chrome fetches the page itself; nothing is replayed to it.
    representationProfile: z.literal('agentrail-browser-direct-v1'),
    // What the collector blocks: requests other than GET, and frames.
    restrictions: z.tuple([z.literal('frames'), z.literal('non-get')]),
    webmcp: z
      .object({
        state: z.enum(['supported', 'unsupported', 'incomplete']),
        api: z.literal('document.modelContext').nullable(),
        revision: z.literal('2026-09-09-experimental').nullable(),
        reasonCode: reason.nullable(),
      })
      .strict(),
    tools: z.array(agentReadinessBrowserToolSchema),
    variants: z
      .array(
        z
          .object({
            mode: z.enum(['no-javascript', 'rendered']),
            documentUrl: url,
            baseUrl: url,
            status: z.number().int().min(100).max(599).nullable(),
            bodySha256: digest.nullable(),
            policySha256: digest.nullable(),
            structure: agentReadinessBrowserStructureSchema,
            declarations: z.array(
              z
                .object({
                  name: z.string(),
                  description: z.string(),
                  complete: z.boolean(),
                })
                .strict(),
            ),
            reasonCodes: z.array(reason),
            /** The entry page's, with JavaScript on; absent elsewhere. */
            accessibility: z
              .array(agentReadinessAccessibilityNodeSchema)
              .optional(),
          })
          .strict(),
      )
      .max(2),
    requests: z.array(
      z
        .object({
          url: z.string().max(2048).nullable(),
          reasonCode: reason,
        })
        .strict(),
    ),
    reasonCodes: z.array(reason),
  })
  .strict();
export type AgentReadinessBrowserPayload = z.infer<
  typeof agentReadinessBrowserPayloadSchema
>;
