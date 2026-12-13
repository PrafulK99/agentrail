import { z } from 'zod';

import { brandSurfaceKindSchema } from '../brand-vaults/closed-values.js';

/**
 * The three documents a check stores as jsonb: the Brand Vault surfaces the
 * repository matched, each surface's two builds, and what changed between
 * them. The database checks only each one's JSON type; these check the
 * shape, on write and on read.
 */

const commitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * One surface the repository matched: an npm package, or a hosted host (for
 * docs, with the path scope of its `host` fact). `productKey` is null on a
 * surface of the company itself, which every product uses.
 */
export const prCheckSurfaceSchema = z
  .strictObject({
    productKey: z.string().min(1).nullable(),
    surfaceKind: brandSurfaceKindSchema,
    entityKey: z.string().min(1),
    package: z.string().min(1).optional(),
    host: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
  })
  .meta({ id: 'PrCheckSurface' });
export type PrCheckSurface = z.infer<typeof prCheckSurfaceSchema>;

/** Every surface the repository matched: a monorepo matches several (HLD 3.2). */
export const prCheckSurfacesSchema = z.array(prCheckSurfaceSchema);
export type PrCheckSurfaces = z.infer<typeof prCheckSurfacesSchema>;

const packageBuildSchema = z.strictObject({
  kind: z.literal('package'),
  url: z.url(),
});
const deploymentBuildSchema = z.strictObject({
  kind: z.literal('deployment'),
  url: z.url(),
});
/**
 * A docs or hosted MCP surface's base: the live host the base branch
 * deployed, with its live deployment's commit.
 */
const liveBuildSchema = z.strictObject({
  kind: z.literal('live'),
  host: z.string().min(1),
  sha: commitShaSchema,
});

/** One surface's two builds: side A is the base build, side B the PR build. */
export const prCheckSurfaceBuildsSchema = z
  .strictObject({
    base: z.discriminatedUnion('kind', [packageBuildSchema, liveBuildSchema]),
    pr: z.discriminatedUnion('kind', [
      packageBuildSchema,
      deploymentBuildSchema,
    ]),
  })
  .meta({ id: 'PrCheckSurfaceBuilds' });
export type PrCheckSurfaceBuilds = z.infer<typeof prCheckSurfaceBuildsSchema>;

/** Every matched surface's builds, in the order of the check's surfaces. */
export const prCheckBuildsSchema = z.array(prCheckSurfaceBuildsSchema);
export type PrCheckBuilds = z.infer<typeof prCheckBuildsSchema>;

/**
 * One exported name of a TypeScript package (HLD 3.4): `Domains.verify`,
 * the ways an agent reaches it from the package's own object
 * (`mailer.domains.verify`), and its signature as text on each side; null on
 * the side it is missing from.
 */
export const prCheckApiNameSchema = z
  .strictObject({
    name: z.string().min(1),
    kind: z.enum(['class', 'method', 'property', 'function', 'value', 'type']),
    paths: z.array(z.string().min(1)),
    before: z.string().nullable(),
    after: z.string().nullable(),
  })
  .meta({ id: 'PrCheckApiName' });
export type PrCheckApiName = z.infer<typeof prCheckApiNameSchema>;

const nameDiffSchema = <Item extends z.ZodType>(item: Item) =>
  z.strictObject({
    added: z.array(item),
    removed: z.array(item),
    changed: z.array(item),
  });

/** One MCP tool, as `tools/list` answers it. */
export const prCheckToolSchema = z
  .strictObject({ name: z.string().min(1) })
  .meta({ id: 'PrCheckTool' });

/**
 * One changed surface (HLD 3.4): a package's files that differ and, for a
 * TypeScript package, its exported names added, removed or changed (null
 * when the build has no type declarations); a docs host's pages whose status
 * or visible text differs; a hosted MCP server's tools added, removed or
 * changed.
 */
export const prCheckChangedSurfaceSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('package'),
      package: z.string().min(1),
      files: z.array(z.string().min(1)).min(1),
      api: nameDiffSchema(prCheckApiNameSchema).nullable(),
    }),
    z.strictObject({
      kind: z.literal('docs'),
      /** The matched surface: two docs surfaces can share a host. */
      entityKey: z.string().min(1),
      host: z.string().min(1),
      pages: z.array(z.url()).min(1),
    }),
    z.strictObject({
      kind: z.literal('mcp_server'),
      entityKey: z.string().min(1),
      host: z.string().min(1),
      tools: nameDiffSchema(prCheckToolSchema),
    }),
  ])
  .meta({ id: 'PrCheckChangedSurface' });
export type PrCheckChangedSurface = z.infer<typeof prCheckChangedSurfaceSchema>;

/** Every changed surface; empty when nothing agents reach differs. */
export const prCheckChangedSchema = z.array(prCheckChangedSurfaceSchema);
export type PrCheckChanged = z.infer<typeof prCheckChangedSchema>;
