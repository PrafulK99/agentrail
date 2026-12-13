import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from '../auth-tenancy/common.js';
import {
  brandAttributeSchema,
  brandEntityKindSchema,
  brandFactCreateAttributeSchema,
  brandFactOriginSchema,
} from './closed-values.js';

/**
 * The Brand Vault page's routes.
 * No response says who added, edited or deleted a fact, or when: those stay
 * in the table and `audit_events`. Entity keys (except a competitor's domain),
 * captures, hashes and research confidence are internal (HLD §6) and are not
 * here either.
 */

/** A fact's value: the shape its attribute's contract gives it. */
const factValueSchema = z.record(z.string(), z.json());

export const brandVaultWorkspaceParamsSchema = z
  .strictObject({ workspaceId: canonicalUuidSchema })
  .meta({ id: 'BrandVaultWorkspaceParams' });

export const brandVaultFactParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
    factId: canonicalUuidSchema,
  })
  .meta({ id: 'BrandVaultFactParams' });

export const brandVaultEntityParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
    entityId: canonicalUuidSchema,
  })
  .meta({ id: 'BrandVaultEntityParams' });

/**
 * A live fact. A deleted fact, and a value research found but its own checks
 * refused, never reach the page (decided 2026-11-07: facts are live or
 * deleted, with no approval).
 */
export const brandVaultFactSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    entityId: canonicalUuidSchema,
    attribute: brandAttributeSchema,
    value: factValueSchema,
    /** The other entity a link fact names (`belongs_to`, `competes_with`, …). */
    linkedEntityId: canonicalUuidSchema.nullable(),
  })
  .meta({ id: 'BrandVaultFact' });
export type BrandVaultFact = z.infer<typeof brandVaultFactSchema>;

export const brandVaultEntitySchema = z
  .strictObject({
    id: canonicalUuidSchema,
    kind: brandEntityKindSchema,
    /**
     * A competitor's key, which the page links: its own domain
     * (`dockyard.example.org`), verified on its homepage, or, for a product with no
     * site of its own, its maker's page's host and path
     * (`docs.github.com/en/actions/concepts/runners/github-hosted-runners`),
     * verified on that page. Null for every other kind, whose keys stay
     * internal.
     */
    domain: z.string().nullable(),
    facts: z.array(brandVaultFactSchema),
  })
  .meta({ id: 'BrandVaultEntity' });

export const brandVaultResponseSchema = z
  .strictObject({
    /** The current version; null until the first is published. */
    versionId: canonicalUuidSchema.nullable(),
    entities: z.array(brandVaultEntitySchema),
  })
  .meta({ id: 'BrandVaultResponse' });
export type BrandVaultResponse = z.infer<typeof brandVaultResponseSchema>;

/** One source of a fact: the document, when it was read, and the excerpt. */
export const brandVaultFactSourceSchema = z
  .strictObject({
    origin: brandFactOriginSchema,
    /** The document; null for a person's fact and for a run. */
    url: z.string().nullable(),
    /** When the document was read; null where there is no document. */
    readAt: canonicalDateTimeSchema.nullable(),
    excerpt: z.string().nullable(),
    /** The agent run that named it, for origin `run`. */
    simulationRunId: canonicalUuidSchema.nullable(),
  })
  .meta({ id: 'BrandVaultFactSource' });

export const brandVaultFactSourcesResponseSchema = z
  .strictObject({ items: z.array(brandVaultFactSourceSchema) })
  .meta({ id: 'BrandVaultFactSourcesResponse' });
export type BrandVaultFactSourcesResponse = z.infer<
  typeof brandVaultFactSourcesResponseSchema
>;

/** The immutable product facts a run used, without storage keys or audit data. */
export const brandVaultVersionParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
    versionId: canonicalUuidSchema,
  })
  .meta({ id: 'BrandVaultVersionParams' });

export const brandVaultVersionResponseSchema = z
  .strictObject({
    versionId: canonicalUuidSchema,
    entities: z.array(
      z.strictObject({
        kind: brandEntityKindSchema,
        name: z.string().nullable(),
        facts: z.array(
          z.strictObject({
            id: canonicalUuidSchema,
            attribute: brandAttributeSchema,
            value: factValueSchema,
          }),
        ),
      }),
    ),
  })
  .meta({ id: 'BrandVaultVersionResponse' });
export type BrandVaultVersionResponse = z.infer<
  typeof brandVaultVersionResponseSchema
>;

export const brandVaultResearchResponseSchema = z
  .strictObject({
    /** The newest run; null before the first. */
    newestRun: z
      .strictObject({
        /** The existing run identity, used to observe a newly requested run. */
        id: canonicalUuidSchema,
        status: z.enum(['running', 'failed', 'finished']),
        /** The customer's sentence, when it failed. */
        failureCause: z.string().nullable(),
      })
      .nullable(),
    /** What the newest full run couldn't read, as fixed sentences. */
    couldNotRead: z.array(z.string()),
  })
  .meta({ id: 'BrandVaultResearchResponse' });
export type BrandVaultResearchResponse = z.infer<
  typeof brandVaultResearchResponseSchema
>;

export const brandVaultFactCreateRequestSchema = z
  .strictObject({
    entityId: canonicalUuidSchema,
    attribute: brandFactCreateAttributeSchema,
    /** Checked against the attribute's own contract. */
    value: factValueSchema,
    linkedEntityId: canonicalUuidSchema.optional(),
  })
  .meta({ id: 'BrandVaultFactCreateRequest' });
export type BrandVaultFactCreateRequest = z.infer<
  typeof brandVaultFactCreateRequestSchema
>;

/**
 * An Admin's edit of one fact: the new value replaces the old one, which is
 * deleted, so research that finds the old value again does not bring it back.
 */
export const brandVaultFactEditRequestSchema = z
  .strictObject({
    /** Checked against the attribute's own contract. */
    value: factValueSchema,
    linkedEntityId: canonicalUuidSchema.optional(),
  })
  .meta({ id: 'BrandVaultFactEditRequest' });
export type BrandVaultFactEditRequest = z.infer<
  typeof brandVaultFactEditRequestSchema
>;

export const brandVaultFactDeletionResponseSchema = z
  .strictObject({ deletedFactId: canonicalUuidSchema })
  .meta({ id: 'BrandVaultFactDeletionResponse' });
export type BrandVaultFactDeletionResponse = z.infer<
  typeof brandVaultFactDeletionResponseSchema
>;

export const brandVaultResearchRequestResponseSchema = z
  .strictObject({ requested: z.literal(true) })
  .meta({ id: 'BrandVaultResearchRequestResponse' });

/**
 * An Admin's correction of a competitor's website. A scheme, a path and a
 * leading `www` are dropped; `https://www.dockyard.example.org/pricing` is stored as
 * `dockyard.example.org`. The competitor keeps its facts. A website another competitor
 * already uses is refused.
 */
export const brandVaultCompetitorDomainRequestSchema = z
  .strictObject({
    domain: z
      .string()
      .trim()
      .min(1)
      .describe(
        "The competitor's website, as a domain or a URL. A scheme, a path and a leading www are dropped.",
      ),
  })
  .meta({ id: 'BrandVaultCompetitorDomainRequest' });
export type BrandVaultCompetitorDomainRequest = z.infer<
  typeof brandVaultCompetitorDomainRequestSchema
>;

export const brandVaultCompetitorDomainResponseSchema = z
  .strictObject({
    id: canonicalUuidSchema.describe(
      'The competitor that now has this website. A new id when the website was not already its domain.',
    ),
    domain: z
      .string()
      .describe('The website as stored, such as dockyard.example.org.'),
  })
  .meta({ id: 'BrandVaultCompetitorDomainResponse' });
export type BrandVaultCompetitorDomainResponse = z.infer<
  typeof brandVaultCompetitorDomainResponseSchema
>;

/**
 * An Admin's addition of a competitor. A scheme, a path and a leading `www`
 * are dropped; `https://www.dockyard.example.org/pricing` is stored as `dockyard.example.org`. A
 * website another active competitor already uses is refused.
 */
export const brandVaultCompetitorCreateRequestSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("The competitor's name, such as Dockyard."),
    domain: z
      .string()
      .trim()
      .min(1)
      .describe(
        "The competitor's website, as a domain or a URL. A scheme, a path and a leading www are dropped.",
      ),
    competesWithEntityId: canonicalUuidSchema
      .optional()
      .describe(
        "The company or product entity ID this competitor competes with, from brand_get_vault. Omit to link to the workspace's company.",
      ),
    why: z
      .string()
      .trim()
      .max(500)
      .optional()
      .describe('Optional short note on why it competes.'),
  })
  .meta({ id: 'BrandVaultCompetitorCreateRequest' });
export type BrandVaultCompetitorCreateRequest = z.infer<
  typeof brandVaultCompetitorCreateRequestSchema
>;

export const brandVaultCompetitorCreateResponseSchema = z
  .strictObject({
    id: canonicalUuidSchema.describe('The competitor entity ID.'),
    name: z.string().describe("The competitor's name as stored."),
    domain: z
      .string()
      .describe('The website as stored, such as dockyard.example.org.'),
    competesWithEntityId: canonicalUuidSchema.describe(
      'The company or product entity ID the competitor is linked to.',
    ),
  })
  .meta({ id: 'BrandVaultCompetitorCreateResponse' });
export type BrandVaultCompetitorCreateResponse = z.infer<
  typeof brandVaultCompetitorCreateResponseSchema
>;
