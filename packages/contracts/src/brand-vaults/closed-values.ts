import { z } from 'zod';

/**
 * The Brand Vault's closed value sets, one per PostgreSQL enum
 * (agentrail/packages/db/migrations/202611051530_brand_vault.ts). Parity with the
 * generated unions is proven by agentrail/apps/api/test/contracts-database-enum-parity.test.ts.
 */

/** Identity kinds. Surface kinds sit in the same list (database design D4). */
export const BRAND_ENTITY_KINDS = [
  'company',
  'product',
  'competitor',
  'capability',
  'plan',
  'access_path',
  'marker',
  'claim',
  'website',
  'docs',
  'api',
  'sdk',
  'cli',
  'mcp_server',
  'web_app',
  'sign_up',
  'platform_app',
  'agent_skill',
  'extension',
  'situation',
] as const;
export const brandEntityKindSchema = z.enum(BRAND_ENTITY_KINDS);
export type BrandEntityKind = z.infer<typeof brandEntityKindSchema>;

/** Which entity kinds are surfaces: the database doesn't say, code does. */
export const BRAND_SURFACE_KINDS = [
  'website',
  'docs',
  'api',
  'sdk',
  'cli',
  'mcp_server',
  'web_app',
  'sign_up',
  'platform_app',
  'agent_skill',
  'extension',
] as const satisfies readonly BrandEntityKind[];
export const brandSurfaceKindSchema = z.enum(BRAND_SURFACE_KINDS);
export type BrandSurfaceKind = z.infer<typeof brandSurfaceKindSchema>;

/** One value per data point; each one's shape is in attribute-values.ts. */
export const BRAND_ATTRIBUTES = [
  'belongs_to',
  'competes_with',
  'name',
  'alias',
  'former_name',
  'host',
  'github_org',
  'status_page',
  'category',
  'audience',
  'common_use',
  'language',
  'release_status',
  'key_page',
  'source_repository',
  'base_url',
  'api_protocol',
  'description_file',
  'api_operation',
  'auth_scheme',
  'key_variable',
  'webhook_event',
  'webhook_secret_variable',
  'registry_package',
  'import_name',
  'install_command',
  'package_version',
  'binary',
  'cli_command',
  'login_method',
  'transport',
  'sign_in',
  'tool_name',
  'server_name',
  'listing',
  'output_host',
  'sign_up_url',
  'form_field',
  'blocker',
  'app_slug',
  'bot_identity',
  'install_url',
  'permission',
  'job',
  'operation',
  'documented_step',
  'documented_order',
  'test_value',
  'needs_first',
  'plan_limit',
  'plan_terms',
  'access_step',
  'key_location',
  'pattern',
  'setup_example',
  'claim_text',
  'checkable_form',
  'importance',
  'situation',
  'wording',
  'done_on',
  'serves',
] as const;
export const brandAttributeSchema = z.enum(BRAND_ATTRIBUTES);
export type BrandAttribute = z.infer<typeof brandAttributeSchema>;

/**
 * The attributes a person may add a fact with: every attribute but the four
 * brand discovery adds. A piece whose design lets a person write one of
 * those adds it here with its own validation, docs and agent surface.
 */
export const brandFactCreateAttributeSchema = brandAttributeSchema.exclude([
  'situation',
  'wording',
  'done_on',
  'serves',
]);

/**
 * A fact is live or deleted (decided 2026-11-07): research's facts go live at
 * once, and a person adds, edits or deletes in place.
 */
export const BRAND_FACT_STATUSES = ['live', 'deleted'] as const;
export const brandFactStatusSchema = z.enum(BRAND_FACT_STATUSES);
export type BrandFactStatus = z.infer<typeof brandFactStatusSchema>;

export const BRAND_FACT_ORIGINS = [
  'file',
  'registry',
  'page',
  'model',
  'research',
  'run',
  'person',
  'attempt',
] as const;
export const brandFactOriginSchema = z.enum(BRAND_FACT_ORIGINS);
export type BrandFactOrigin = z.infer<typeof brandFactOriginSchema>;

/** Each research provider adapter maps its own confidence words to these. */
export const BRAND_RESEARCH_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const brandResearchConfidenceSchema = z.enum(BRAND_RESEARCH_CONFIDENCES);
export type BrandResearchConfidence = z.infer<
  typeof brandResearchConfidenceSchema
>;

export const BRAND_RESEARCH_TRIGGERS = [
  'first_fill',
  'weekly',
  'change',
  'connection',
  'admin',
  'run_feedback',
  'known_good_failed',
  'attempts',
] as const;
export const brandResearchTriggerSchema = z.enum(BRAND_RESEARCH_TRIGGERS);
export type BrandResearchTrigger = z.infer<typeof brandResearchTriggerSchema>;

export const BRAND_CAPTURE_REQUEST_STATES = [
  'waiting',
  'running',
  'ended',
] as const;
export const brandCaptureRequestStateSchema = z.enum(
  BRAND_CAPTURE_REQUEST_STATES,
);
export type BrandCaptureRequestState = z.infer<
  typeof brandCaptureRequestStateSchema
>;

/**
 * The service that read a page our own collector could not: context.dev's
 * scrape, or Exa's copy. A capture our collector read has none.
 */
export const BRAND_CAPTURE_READERS = ['context_dev', 'exa'] as const;
export const brandCaptureReaderSchema = z.enum(BRAND_CAPTURE_READERS);
export type BrandCaptureReader = z.infer<typeof brandCaptureReaderSchema>;
