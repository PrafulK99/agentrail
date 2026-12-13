import { z } from 'zod';

export const AGENT_READINESS_SURFACE_KINDS = [
  'website',
  'docs',
  'app',
] as const;

export const agentReadinessSurfaceKindSchema = z.enum(
  AGENT_READINESS_SURFACE_KINDS,
);

export const agentReadinessSurfaceSchema = z
  .object({
    id: z.string().trim().min(1),
    kind: agentReadinessSurfaceKindSchema,
    url: z.url({ protocol: /^https?$/ }),
  })
  .strict()
  .meta({ id: 'AgentReadinessSurface' });

// Whole decoded names; key/token/signature are deliberately conservative.
export function hasAgentReadinessCredentialQuery(url: URL): boolean {
  return [...url.searchParams.keys()].some((name) =>
    /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|client[_-]?secret|client_assertion|oauth_token|oauth_signature|sig|key|token|secret|password|authorization|signature|x-amz-.+|x-goog-.+)$/i.test(
      name,
    ),
  );
}

export type AgentReadinessSurfaceKind = z.infer<
  typeof agentReadinessSurfaceKindSchema
>;
export type AgentReadinessSurface = z.infer<typeof agentReadinessSurfaceSchema>;

export type SurfaceKind = AgentReadinessSurfaceKind;
export type Surface = AgentReadinessSurface;
