import { z } from 'zod';

import type { BrandAttribute } from './closed-values.js';

/**
 * One value contract per attribute.
 * Each checks `brand_facts.value` on write and types the snapshot. A link
 * names its other entity in `brand_facts.value_entity_id`, never in the value,
 * so a link's value carries only what the link says beyond its target.
 */

const text = z.strictObject({ text: z.string() });
const url = z.strictObject({ url: z.string() });
const named = z.strictObject({ name: z.string() });
const command = z.strictObject({ command: z.string() });

/** The five kinds of documented step, each matched against its own record part. */
export const DOCUMENTED_STEP_KINDS = [
  'api_call',
  'cli_command',
  'config_edit',
  'sdk_call',
  'ui_action',
] as const;
export type DocumentedStepKind = (typeof DOCUMENTED_STEP_KINDS)[number];

export const ALIAS_SCOPES = ['product', 'shared', 'ambiguous'] as const;
export const aliasScopeSchema = z.enum(ALIAS_SCOPES);
export type AliasScope = z.infer<typeof aliasScopeSchema>;

/**
 * A JSON Schema, kept whole: an operation's response with every component it
 * references copied in as `$defs` (LLD D14).
 */
const jsonSchema = z.union([z.boolean(), z.record(z.string(), z.json())]);

export const attributeValueSchemas = {
  belongs_to: z.strictObject({}),
  competes_with: z.strictObject({ why: z.string() }),
  name: text,
  alias: z.strictObject({ text: z.string(), scope: aliasScopeSchema }),
  former_name: text,
  host: z.strictObject({ host: z.string(), path: z.string().optional() }),
  github_org: z.strictObject({ org: z.string() }),
  status_page: url,
  category: z.strictObject({ need: z.string(), category: z.string() }),
  audience: text,
  common_use: text,
  language: z.strictObject({ language: z.string() }),
  release_status: z.strictObject({
    status: z.enum(['ga', 'beta', 'preview', 'deprecated']),
  }),
  key_page: z.strictObject({ url: z.string(), purpose: z.string() }),
  source_repository: url,
  base_url: z.strictObject({
    url: z.string(),
    environment: z.enum(['live', 'sandbox']),
  }),
  api_protocol: z.strictObject({
    protocol: z.enum(['rest', 'graphql', 'grpc', 'soap']),
  }),
  description_file: z.strictObject({
    url: z.string(),
    format: z.enum(['openapi', 'graphql_schema']),
  }),
  api_operation: z.strictObject({
    method: z.string(),
    path: z.string(),
    responses: z.record(z.string(), jsonSchema),
  }),
  auth_scheme: z.strictObject({
    scheme: z.string(),
    key_format: z.string().optional(),
  }),
  key_variable: named,
  webhook_event: z.strictObject({ event: z.string() }),
  webhook_secret_variable: named,
  registry_package: z.strictObject({
    registry: z.string(),
    package: z.string(),
    role: z.enum([
      'library',
      'docker_image',
      'github_action',
      'terraform_provider',
      'cli',
      'mcp_server',
      'extension',
      'skill',
    ]),
  }),
  import_name: text,
  install_command: command,
  package_version: z.strictObject({
    version: z.string(),
    published_at: z.string(),
  }),
  binary: named,
  cli_command: command,
  login_method: z.strictObject({
    method: z.enum(['browser', 'key', 'password', 'sso', 'email_link']),
  }),
  transport: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('remote'),
      transport: z.string(),
      url: z.string(),
    }),
    z.strictObject({ kind: z.literal('local'), command: z.string() }),
  ]),
  sign_in: z.strictObject({
    method: z.enum(['oauth', 'header', 'variable', 'none']),
    name: z.string().optional(),
  }),
  tool_name: z.strictObject({
    name: z.string(),
    output_schema: jsonSchema.optional(),
  }),
  server_name: named,
  listing: z.strictObject({ directory: z.string(), url: z.string() }),
  output_host: z.strictObject({ host: z.string() }),
  sign_up_url: url,
  form_field: z.strictObject({
    name: z.string(),
    type: z.string(),
    required: z.boolean(),
  }),
  blocker: z.strictObject({
    kind: z.enum([
      'captcha',
      'email_confirmation',
      'phone',
      'sales',
      'waitlist',
      'card',
    ]),
  }),
  app_slug: z.strictObject({ platform: z.string(), slug: z.string() }),
  bot_identity: named,
  install_url: url,
  permission: named,
  job: text,
  // On each surface the capability's link names: an API method and path, a
  // CLI command or an MCP tool, or a web app's page, action and request.
  operation: z.union([
    z.strictObject({ op: z.string() }),
    z.strictObject({
      page: z.string(),
      action: z.string(),
      request: z.string(),
    }),
  ]),
  // One step of a job as the company's own docs page gives it (decision F,
  // 2026-11-08), in the docs' order within the job. `action` is the docs'
  // own words (the command, the line added to a file, the URL, the button).
  // `check` is the docs' own "check it worked" line, kept only when it names
  // an expected text the page shows in code formatting; a step whose page
  // states none has none.
  documented_step: z.strictObject({
    order: z.int().min(1),
    kind: z.enum(DOCUMENTED_STEP_KINDS),
    action: z.string().min(1),
    surface: z.string(),
    /** Only a person can do it, outside the agent's sandbox. */
    needs_person: z.boolean(),
    check: z
      .strictObject({ text: z.string(), expected: z.string().min(1) })
      .optional(),
  }),
  documented_order: text,
  test_value: z.strictObject({ name: z.string(), value: z.string() }),
  needs_first: text,
  plan_limit: text,
  // A term the page doesn't state is left out, not stored as false.
  plan_terms: z.strictObject({
    free: z.boolean(),
    card_required: z.boolean().optional(),
    trial: z.string().optional(),
    test_mode: z.boolean().optional(),
  }),
  access_step: z.strictObject({
    order: z.int(),
    text: z.string(),
    /**
     * The step needs a person: the developer has to do something outside
     * the agent's own actions, such as confirming an email.
     */
    needs_person: z.boolean(),
  }),
  key_location: z.strictObject({ url: z.string(), text: z.string() }),
  pattern: z.strictObject({
    kind: z.enum([
      'config_file',
      'yaml_key',
      'label',
      'credential_variable',
      'github_action',
      'app_install',
    ]),
    text: z.string(),
    valid_values: z.array(z.string()).optional(),
  }),
  setup_example: text,
  claim_text: z.strictObject({ text: z.string(), url: z.string() }),
  checkable_form: text,
  // How important an entity is to the company's customers, 0 (not at all)
  // to 4 (central), as Haiku scores it: the vault ranks products by it.
  importance: z.strictObject({ level: z.int().min(0).max(4) }),
  /** A situation the company's own site states: what is true, and what the team wants. */
  situation: z.strictObject({ text: z.string(), wants: z.string() }),
  /** A situation in the words people use for it outside the company's site. */
  wording: text,
  /** A link from a job to a surface it can be done on. */
  done_on: z.strictObject({}),
  /** A link from a job to a situation it serves. */
  serves: z.strictObject({}),
} as const satisfies Record<BrandAttribute, z.ZodType>;

export type AttributeValueSchemas = typeof attributeValueSchemas;
export type AttributeValue<A extends BrandAttribute> = z.infer<
  AttributeValueSchemas[A]
>;
