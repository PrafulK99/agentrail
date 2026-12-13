import { z } from 'zod';

import { agentReadinessSurfaceSchema } from './surfaces.js';

export const AGENT_READINESS_OBSERVATION_KINDS = [
  'http',
  'dns',
  'browser',
  'protocol',
] as const;
export const AGENT_READINESS_OBSERVATION_STATES = [
  'complete',
  'missing',
  'blocked',
  'truncated',
  'error',
  'unsupported',
] as const;

export const AGENT_READINESS_SKILL_ARTIFACT_TYPES = [
  'skill-md',
  'archive',
] as const;
export type AgentReadinessSkillArtifactType =
  (typeof AGENT_READINESS_SKILL_ARTIFACT_TYPES)[number];

/** Structured metadata on an HTTP observation read as an Agent Skills artifact. */
export const agentReadinessSkillArtifactMetadataSchema = z
  .object({
    type: z.enum(AGENT_READINESS_SKILL_ARTIFACT_TYPES),
  })
  .strict();
export type AgentReadinessSkillArtifactMetadata = z.infer<
  typeof agentReadinessSkillArtifactMetadataSchema
>;

const identifierSchema = z.string().trim().min(1);
const httpUrlSchema = z.url({ protocol: /^https?$/ });

export const agentReadinessHeaderFieldSchema = z
  .object({
    name: z.string().min(1),
    value: z.string(),
  })
  .strict();

export const agentReadinessHeaderFieldsSchema = z
  .array(agentReadinessHeaderFieldSchema)
  .readonly();

const observationBaseSchema = z
  .object({
    id: identifierSchema,
    attemptId: identifierSchema,
    resourceId: identifierSchema,
    surfaceIds: z.array(identifierSchema).readonly(),
    requestedUrl: httpUrlSchema,
    finalUrl: httpUrlSchema,
    capturedAt: z.iso.datetime({ offset: true }),
    kind: z.enum(AGENT_READINESS_OBSERVATION_KINDS),
    request: z
      .object({
        method: z.string().trim().min(1),
        headers: agentReadinessHeaderFieldsSchema,
        bodySha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .nullable(),
      })
      .strict(),
    response: z
      .object({
        status: z.number().int().min(100).max(599).nullable(),
        headers: agentReadinessHeaderFieldsSchema,
        text: z.string().nullable(),
      })
      .strict(),
    state: z.enum(AGENT_READINESS_OBSERVATION_STATES),
    reasonCode: z.string().min(1).nullable(),
    payload: z.unknown(),
  })
  .strict();

const dnsNameSchema = z
  .string()
  .max(254)
  .regex(/^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+$/);
const dnsTypeSchema = z.number().int().min(1).max(65535);
const dnsQueryTypesSchema = z.array(dnsTypeSchema).min(1).max(32).readonly();
/** True when a name can be asked of DNS: labels up to 63, 254 in all. */
export function isDnsQueryName(name: string): boolean {
  return dnsNameSchema.safeParse(name.toLowerCase().replace(/\.?$/, '.'))
    .success;
}
/** A DNS query asked for no record types, or more than one query carries. */
export class DnsQueryTypesError extends Error {
  override readonly name = 'DnsQueryTypesError';
}
export function canonicalDnsQueryIdentity(
  name: string,
  types: readonly number[],
): string {
  const queryName = dnsNameSchema.parse(
    name.toLowerCase().replace(/\.?$/, '.'),
  );
  const queryTypes = [
    ...new Set(types.map((type) => dnsTypeSchema.parse(type))),
  ].sort((a, b) => a - b);
  if (!queryTypes.length || queryTypes.length > 32)
    throw new DnsQueryTypesError(
      'Naming a DNS query failed: it needs between 1 and 32 record types',
    );
  return `agentrail-dns:v1:${queryName}?types=${queryTypes.join(',')}`;
}
export const agentReadinessDnsPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    queryName: dnsNameSchema,
    queryTypes: dnsQueryTypesSchema,
    responses: z
      .array(
        z
          .object({
            queryName: dnsNameSchema,
            queryType: dnsTypeSchema,
            responderAddress: z.union([z.ipv4(), z.ipv6()]),
            transport: z.enum(['udp', 'tcp']),
            rcode: z.number().int().min(0).max(15),
            truncated: z.boolean(),
            packetBase64: z.base64().min(16).max(87380),
            records: z
              .array(
                z
                  .object({
                    name: z.string().max(254),
                    type: dnsTypeSchema,
                    class: z.number().int().min(0).max(65535),
                    ttl: z.number().int().nonnegative().max(4294967295),
                    section: z.enum(['answer', 'authority', 'additional']),
                    rdataOffset: z.number().int().nonnegative().max(65535),
                    rdataBase64: z.base64().max(87380),
                  })
                  .strict(),
              )
              .readonly(),
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();
const dnsObservationSchema = observationBaseSchema
  .extend({
    kind: z.literal('dns'),
    requestedUrl: z.string().startsWith('agentrail-dns:v1:'),
    finalUrl: z.string().startsWith('agentrail-dns:v1:'),
    payload: agentReadinessDnsPayloadSchema,
  })
  .superRefine((observation, context) => {
    const payload = observation.payload;
    // These refinements can be continuable in Zod. The base schema already
    // reports their issues; never call the strict helper with invalid input.
    if (
      !dnsNameSchema.safeParse(payload.queryName).success ||
      !dnsQueryTypesSchema.safeParse(payload.queryTypes).success
    )
      return;
    const identity = canonicalDnsQueryIdentity(
      payload.queryName,
      payload.queryTypes,
    );
    if (
      payload.responses.some(
        (response) =>
          response.queryName !== payload.queryName ||
          !payload.queryTypes.includes(response.queryType),
      ) ||
      observation.resourceId !== identity ||
      observation.requestedUrl !== identity ||
      observation.finalUrl !== identity ||
      payload.queryTypes.join(',') !==
        [...new Set(payload.queryTypes)].sort((a, b) => a - b).join(',')
    )
      context.addIssue({
        code: 'custom',
        message: 'DNS identity must match canonical grouped query payload',
      });
  });
export const agentReadinessObservationSchema = z
  .discriminatedUnion('kind', [
    observationBaseSchema.extend({
      kind: z.enum(['http', 'browser', 'protocol']),
    }),
    dnsObservationSchema,
  ])
  .meta({ id: 'AgentReadinessObservation' });
export type AgentReadinessDnsPayload = z.infer<
  typeof agentReadinessDnsPayloadSchema
>;

export const agentReadinessObservationBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    collectionVersion: identifierSchema,
    referenceTime: z.iso.datetime({ offset: true }),
    observations: z.array(agentReadinessObservationSchema).readonly(),
  })
  .strict()
  .meta({ id: 'AgentReadinessObservationBundle' });

export const agentReadinessCaptureBundleSchema =
  agentReadinessObservationBundleSchema
    .extend({ surfaces: z.array(agentReadinessSurfaceSchema).readonly() })
    .strict()
    .meta({ id: 'AgentReadinessCaptureBundle' });

export type AgentReadinessHeaderField = z.infer<
  typeof agentReadinessHeaderFieldSchema
>;
export type AgentReadinessHeaderFields = z.infer<
  typeof agentReadinessHeaderFieldsSchema
>;
export type AgentReadinessObservation = z.infer<
  typeof agentReadinessObservationSchema
>;
export type AgentReadinessObservationBundle = z.infer<
  typeof agentReadinessObservationBundleSchema
>;
export type AgentReadinessCaptureBundle = z.infer<
  typeof agentReadinessCaptureBundleSchema
>;

export type HeaderFields = AgentReadinessHeaderFields;
export type Observation = AgentReadinessObservation;
export type ObservationBundle = AgentReadinessObservationBundle;
export type CaptureBundle = AgentReadinessCaptureBundle;
