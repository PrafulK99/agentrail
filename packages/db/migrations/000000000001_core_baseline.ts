import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      String.raw`
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE TYPE public.agent_readiness_coverage AS ENUM (
    'done',
    'budget_ran_out',
    'stopped'
);

CREATE TYPE public.agent_readiness_scan_ending AS ENUM (
    'finished',
    'failed',
    'interrupted',
    'sign_in_required'
);

CREATE TYPE public.agent_readiness_scan_state AS ENUM (
    'waiting',
    'running',
    'scoring',
    'ended'
);

CREATE TYPE public.agent_readiness_scan_trigger AS ENUM (
    'scheduled',
    'scan_now',
    'settings_saved'
);

CREATE TYPE public.agent_readiness_surface_kind AS ENUM (
    'website',
    'docs',
    'app'
);

CREATE TYPE public.agent_tool_client_class AS ENUM (
    'agent',
    'cli',
    'scanner',
    'internal'
);

CREATE TYPE public.agent_tool_outcome AS ENUM (
    'ok',
    'tool_error',
    'error',
    'auth_challenge',
    'unsupported_transport'
);

CREATE TYPE public.agent_tool_surface AS ENUM (
    'mcp',
    'webmcp',
    'cli',
    'api'
);

CREATE TYPE public.api_key_permission AS ENUM (
    'workflows:read',
    'workflows:write',
    'scenarios:read',
    'scenarios:write',
    'executions:read',
    'executions:write'
);

CREATE TYPE public.attempt_producer_role AS ENUM (
    'start',
    'progress',
    'terminal'
);

CREATE TYPE public.audit_actor_type AS ENUM (
    'user',
    'support',
    'system',
    'external_auth',
    'agent',
    'app',
    'api_key'
);

CREATE TYPE public.auth_event_result AS ENUM (
    'applied',
    'ignored_stale',
    'ignored_unmapped',
    'ignored_unsupported',
    'reconciliation_scheduled'
);

CREATE TYPE public.auth_event_type AS ENUM (
    'user_created',
    'user_updated',
    'user_deleted',
    'organization_created',
    'organization_updated',
    'organization_deleted',
    'membership_created',
    'membership_updated',
    'membership_deleted',
    'invitation_created',
    'invitation_resent',
    'invitation_accepted',
    'invitation_revoked',
    'session_created',
    'session_revoked',
    'agent_registration_created',
    'agent_registration_claim_attempt_created',
    'agent_registration_claim_completed',
    'agent_registration_credential_issued',
    'agent_registration_refreshed',
    'agent_registration_organization_switched'
);

CREATE TYPE public.auth_sync_action AS ENUM (
    'organization_setup',
    'organization_rename',
    'membership_activate',
    'membership_promote',
    'membership_demote',
    'membership_deactivate',
    'invitation_issue',
    'invitation_accept',
    'invitation_decline',
    'invitation_revoke',
    'invitation_resend',
    'user_disable'
);

CREATE TYPE public.auth_sync_initiator_type AS ENUM (
    'user',
    'support',
    'system',
    'agent'
);

CREATE TYPE public.auth_sync_resource_type AS ENUM (
    'user',
    'organization',
    'membership',
    'invitation'
);

CREATE TYPE public.auth_sync_status AS ENUM (
    'pending',
    'in_progress',
    'outcome_unknown',
    'succeeded',
    'failed'
);

CREATE TYPE public.authentication_mode AS ENUM (
    'direct_user',
    'impersonated_user',
    'claimed_agent',
    'system',
    'external_auth',
    'connected_app',
    'api_key'
);

CREATE TYPE public.brand_attempt_kind AS ENUM (
    'getting_in',
    'keys',
    'explore',
    'job'
);

CREATE TYPE public.brand_attempt_result AS ENUM (
    'done',
    'located',
    'stopped',
    'not_made'
);

CREATE TYPE public.brand_attribute AS ENUM (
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
    'documented_step',
    'situation',
    'wording',
    'done_on',
    'serves'
);

CREATE TYPE public.brand_capture_reader AS ENUM (
    'context_dev',
    'exa'
);

CREATE TYPE public.brand_capture_request_state AS ENUM (
    'waiting',
    'running',
    'ended'
);

CREATE TYPE public.brand_entity_kind AS ENUM (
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
    'situation'
);

CREATE TYPE public.brand_fact_origin AS ENUM (
    'file',
    'registry',
    'page',
    'model',
    'research',
    'run',
    'person',
    'attempt'
);

CREATE TYPE public.brand_fact_status AS ENUM (
    'live',
    'deleted'
);

CREATE TYPE public.brand_research_confidence AS ENUM (
    'high',
    'medium',
    'low'
);

CREATE TYPE public.brand_research_trigger AS ENUM (
    'first_fill',
    'weekly',
    'change',
    'connection',
    'admin',
    'run_feedback',
    'known_good_failed',
    'attempts'
);

CREATE TYPE public.connected_app_auth_record_kind AS ENUM (
    'session',
    'interaction',
    'grant',
    'authorization_code',
    'device_code',
    'access_token',
    'refresh_token',
    'client',
    'replay_detection'
);

CREATE TYPE public.connected_app_interface AS ENUM (
    'mcp',
    'cli'
);

CREATE TYPE public.connector_client AS ENUM (
    'claude',
    'chatgpt',
    'codex',
    'cursor',
    'other'
);

CREATE TYPE public.connector_inspection_outcome AS ENUM (
    'inspected',
    'second_factor',
    'consent_not_found',
    'registration_refused',
    'sign_in_failed',
    'server_unreachable',
    'private_address',
    'time_limit',
    'runner_failed',
    'unclaimed',
    'runner_silent',
    'credential_unavailable',
    'server_invalid'
);

CREATE TYPE public.connector_inspection_state AS ENUM (
    'queued',
    'running',
    'finished',
    'could_not_run'
);

CREATE TYPE public.connector_inspection_trigger AS ENUM (
    'person',
    'daily'
);

CREATE TYPE public.connector_tool_method AS ENUM (
    'tools/call',
    'resources/read',
    'prompts/get'
);

CREATE TYPE public.conversation_event_kind AS ENUM (
    'question',
    'model_reply',
    'tool_result',
    'approval_card',
    'decision',
    'stop',
    'answer_ended',
    'cost',
    'rating',
    'deleted',
    'compaction'
);

CREATE TYPE public.feedback_category AS ENUM (
    'documentation',
    'missing_capability',
    'error',
    'confusing_output',
    'access',
    'other'
);

CREATE TYPE public.feedback_outcome AS ENUM (
    'succeeded',
    'friction',
    'blocked'
);

CREATE TYPE public.feedback_project_status AS ENUM (
    'accepting',
    'paused'
);

CREATE TYPE public.feedback_provenance AS ENUM (
    'customer',
    'verified_agent',
    'unverified'
);

CREATE TYPE public.feedback_redaction_kind AS ENUM (
    'private_key',
    'bearer_token',
    'jwt',
    'api_key',
    'assigned_secret'
);

CREATE TYPE public.feedback_route AS ENUM (
    'hosted_form',
    'endpoint',
    'forwarded'
);

CREATE TYPE public.feedback_surface AS ENUM (
    'web',
    'api',
    'mcp',
    'cli',
    'other'
);

CREATE TYPE public.integration_connection_status AS ENUM (
    'connected',
    'paused',
    'disconnected'
);

CREATE TYPE public.integration_end_reason AS ENUM (
    'admin',
    'removed_at_vendor',
    'workspace_deleted',
    'org_deleted'
);

CREATE TYPE public.integration_provider AS ENUM (
    'github',
    'slack',
    'linear'
);

CREATE TYPE public.invitation_status AS ENUM (
    'issuing',
    'pending',
    'accepted',
    'declined',
    'revoked',
    'expired',
    'failed'
);

CREATE TYPE public.journey_actor_basis AS ENUM (
    'verified',
    'declared',
    'observed'
);

CREATE TYPE public.journey_actor_kind AS ENUM (
    'agent',
    'person',
    'unknown',
    'crawler'
);

CREATE TYPE public.journey_alert_entry_surface AS ENUM (
    'api',
    'mcp',
    'web_app',
    'docs'
);

CREATE TYPE public.journey_alert_outcome_kind AS ENUM (
    'job',
    'outside',
    'none',
    'probe'
);

CREATE TYPE public.journey_alert_replay_reason AS ENUM (
    'no_job',
    'agent_not_runnable',
    'model_not_recorded'
);

CREATE TYPE public.journey_alert_replay_state AS ENUM (
    'not_possible',
    'running',
    'explained',
    'not_reproduced'
);

CREATE TYPE public.journey_alert_result AS ENUM (
    'finished',
    'stopped'
);

CREATE TYPE public.journey_alert_slack_state AS ENUM (
    'not_sent',
    'sent',
    'channel_unavailable'
);

CREATE TYPE public.journey_alert_stop_kind AS ENUM (
    'job',
    'outside'
);

CREATE TYPE public.journey_alert_stop_state AS ENUM (
    'open',
    'resolved'
);

CREATE TYPE public.journey_anchor_basis AS ENUM (
    'principal',
    'earliest'
);

CREATE TYPE public.journey_coverage_state AS ENUM (
    'receiving',
    'not_observed',
    'not_observable'
);

CREATE TYPE public.journey_link_refusal AS ENUM (
    'mixed-tenant',
    'duplicate-span',
    'duplicate-served-marker',
    'invalid-served-marker',
    'too-large'
);

CREATE TYPE public.journey_member_state AS ENUM (
    'proven',
    'inferred',
    'ambiguous'
);

CREATE TYPE public.journey_revision_kind AS ENUM (
    'merged',
    'split',
    'reanchored',
    'upgraded',
    'downgraded'
);

CREATE TYPE public.journey_source_kind AS ENUM (
    'edge',
    'node',
    'cloudflare_logs',
    'vercel_logs',
    'browser',
    'clickhouse',
    'hosted_mcp'
);

CREATE TYPE public.journey_surface AS ENUM (
    'edge',
    'firewall',
    'browser',
    'http',
    'mcp',
    'a2a',
    'genai',
    'auth',
    'payment',
    'custom'
);

CREATE TYPE public.membership_status AS ENUM (
    'active',
    'inactive'
);

CREATE TYPE public.model_spend_feature AS ENUM (
    'simulations',
    'brand_research',
    'brand_discovery',
    'workflow_generation',
    'sdk_setup'
);

CREATE TYPE public.model_spend_resource_type AS ENUM (
    'simulation_run',
    'brand_research_run',
    'brand_attempt',
    'sdk_setup_attempt'
);

CREATE TYPE public.model_spend_source AS ENUM (
    'agent',
    'judge',
    'question'
);

CREATE TYPE public.onboarding_step AS ENUM (
    'researching',
    'generating',
    'done'
);

CREATE TYPE public.organization_role AS ENUM (
    'admin',
    'member'
);

CREATE TYPE public.organization_status AS ENUM (
    'pending_setup',
    'active',
    'disabled'
);

CREATE TYPE public.plugin_environment AS ENUM (
    'production',
    'test'
);

CREATE TYPE public.plugin_performance_run_state AS ENUM (
    'projected',
    'limited'
);

CREATE TYPE public.plugin_platform AS ENUM (
    'chatgpt',
    'claude'
);

CREATE TYPE public.pr_check_conclusion AS ENUM (
    'success',
    'failure',
    'neutral',
    'skipped'
);

CREATE TYPE public.pr_check_reason AS ENUM (
    'unmatched',
    'no_base_build',
    'no_pr_build',
    'preview_needs_sign_in',
    'nothing_changed',
    'no_check_file',
    'invalid_check_file',
    'not_tested_on_push',
    'superseded',
    'pr_closed',
    'could_not_finish'
);

CREATE TYPE public.pr_check_state AS ENUM (
    'finding_builds',
    'testing',
    'ended'
);

CREATE TYPE public.recommendation_cause AS ENUM (
    'couldnt_find_it',
    'wrong_or_stale_content',
    'human_only_wall',
    'unhelpful_error',
    'missing_surface',
    'unexpected_naming',
    'our_environment'
);

CREATE TYPE public.recommendation_stage AS ENUM (
    'find',
    'choose',
    'sign_up',
    'use'
);

CREATE TYPE public.recommendation_status AS ENUM (
    'open',
    'fixed',
    'muted'
);

CREATE TYPE public.recommendation_what_happened AS ENUM (
    'blocked',
    'picked_a_competitor',
    'finished_with_extra_steps',
    'recovered'
);

CREATE TYPE public.scenario_kind AS ENUM (
    'not_named',
    'named',
    'head_to_head'
);

CREATE TYPE public.scenario_starter_mode AS ENUM (
    'auto',
    'empty',
    'selected'
);

CREATE TYPE public.sdk_setup_attempt_failure AS ENUM (
    'could_not_start',
    'clone_failed',
    'agent_ended',
    'interrupted',
    'lease_expired',
    'provider_refused',
    'no_result',
    'refused_change',
    'secret_found',
    'write_access_missing',
    'connection_ended',
    'github_refused',
    'pr_merged',
    'publish_gave_up'
);

CREATE TYPE public.sdk_setup_attempt_mode AS ENUM (
    'cloud',
    'local'
);

CREATE TYPE public.sdk_setup_attempt_status AS ENUM (
    'queued',
    'running',
    'publishing',
    'pr_opened',
    'pr_updated',
    'no_changes',
    'reported',
    'failed',
    'superseded'
);

CREATE TYPE public.sdk_setup_discovery_failure AS ENUM (
    'repository_gone',
    'github_refused',
    'github_unavailable',
    'repository_too_large',
    'repository_empty',
    'could_not_finish'
);

CREATE TYPE public.sdk_setup_discovery_status AS ENUM (
    'pending',
    'running',
    'discovered',
    'failed'
);

CREATE TYPE public.sdk_setup_hosts_from AS ENUM (
    'github_deployment',
    'brand_vault',
    'admin'
);

CREATE TYPE public.sdk_setup_pr_state AS ENUM (
    'open',
    'closed',
    'merged'
);

CREATE TYPE public.sdk_setup_sdk_package AS ENUM (
    'agentrail-edge',
    'agentrail-browser',
    'agentrail-node',
    'agentrail-cli-sdk',
    'agentrail-go',
    'agentrail-python'
);

CREATE TYPE public.sdk_setup_service_kind AS ENUM (
    'edge',
    'browser',
    'server',
    'cli'
);

CREATE TYPE public.sdk_setup_service_runtime AS ENUM (
    'javascript',
    'go',
    'python'
);

CREATE TYPE public.session_cookie_policy AS ENUM (
    'loopback_http',
    'https'
);

CREATE TYPE public.simulation_artifact_kind AS ENUM (
    'stream',
    'stderr',
    'session',
    'workspace',
    'diff',
    'network',
    'setup',
    'state_read',
    'browser',
    'simulated_user'
);

CREATE TYPE public.simulation_ask_type AS ENUM (
    'comparison',
    'job',
    'info'
);

CREATE TYPE public.simulation_cadence AS ENUM (
    'daily',
    'weekly'
);

CREATE TYPE public.simulation_claimed_outcome AS ENUM (
    'done',
    'partly_done',
    'not_done',
    'asked_question'
);

CREATE TYPE public.simulation_coverage_failure_type AS ENUM (
    'provider_error',
    'refused',
    'rejected_citation',
    'rejected_product',
    'schema_error',
    'unobservable',
    'internal_error'
);

CREATE TYPE public.simulation_coverage_outcome AS ENUM (
    'judged',
    'failed'
);

CREATE TYPE public.simulation_data_point_kind AS ENUM (
    'final_choice',
    'unlisted_product_name',
    'mentioned',
    'discovered',
    'discovery_available',
    'searches_before_answer',
    'pages_before_answer',
    'recommended',
    'reason_against',
    'claimed_outcome',
    'failure_kind',
    'surface_used',
    'step_reached',
    'signal',
    'outcome',
    'needed_person',
    'first_error',
    'stuck',
    'product_touching_steps',
    'steps_after_dead_end',
    'repeated_steps',
    'served_edit',
    'product_step',
    'company_host_visited',
    'used_product',
    'step_attempted',
    'step_succeeded',
    'product_error',
    'visited_docs',
    'judged_phases'
);

CREATE TYPE public.simulation_execution_closer AS ENUM (
    'runner',
    'lease_sweep',
    'claim'
);

CREATE TYPE public.simulation_failure_kind AS ENUM (
    'product_api_error',
    'product_docs_problem',
    'package_install_failure',
    'version_conflict',
    'missing_credentials',
    'environment',
    'agent_code',
    'existing_code',
    'network',
    'not_a_problem'
);

CREATE TYPE public.simulation_fault_class AS ENUM (
    'product_bug',
    'product_docs',
    'missing_surface',
    'access_blocked',
    'human_only_wall',
    'stale_credential',
    'expected_gate_cleared',
    'protocol_probe',
    'agent_mistake'
);

CREATE TYPE public.simulation_gate_run AS ENUM (
    'known_good',
    'do_nothing'
);

CREATE TYPE public.simulation_install_probe_state AS ENUM (
    'waiting',
    'running',
    'ended'
);

CREATE TYPE public.simulation_judged_product_kind AS ENUM (
    'workspace_product',
    'competitor',
    'unlisted'
);

CREATE TYPE public.simulation_judging_state AS ENUM (
    'judging',
    'judged',
    'failed',
    'no_record'
);

CREATE TYPE public.simulation_judging_status AS ENUM (
    'queued',
    'judging',
    'judged',
    'partial',
    'skipped',
    'unobservable',
    'failed'
);

CREATE TYPE public.simulation_key_placement AS ENUM (
    'proxy_swap',
    'environment'
);

CREATE TYPE public.simulation_llm_validator_status AS ENUM (
    'passed',
    'rejected_citation',
    'rejected_product',
    'refused',
    'schema_error',
    'provider_error'
);

CREATE TYPE public.simulation_mcp_setting AS ENUM (
    'found',
    'preinstalled'
);

CREATE TYPE public.simulation_no_choice_reason AS ENUM (
    'asked_question',
    'listed_without_choosing',
    'no_answer',
    'diy_built_own'
);

CREATE TYPE public.simulation_outcome AS ENUM (
    'used_the_product',
    'needed_person_then_used',
    'didnt_get_there',
    'not_reached',
    'undetermined',
    'done_expected_route',
    'done_other_route',
    'done_needed_person',
    'not_reached_diy',
    'not_reached_competitor',
    'not_reached_other',
    'unobservable'
);

CREATE TYPE public.simulation_preparation_state AS ENUM (
    'queued',
    'building'
);

CREATE TYPE public.simulation_record_observability AS ENUM (
    'complete',
    'partial_network',
    'partial_stream',
    'unobservable'
);

CREATE TYPE public.simulation_run_ending AS ENUM (
    'finished',
    'agent_failed',
    'time_limit_reached',
    'could_not_start',
    'interrupted',
    'cancelled'
);

CREATE TYPE public.simulation_run_kind AS ENUM (
    'scenario',
    'gate',
    'baseline'
);

CREATE TYPE public.simulation_run_state AS ENUM (
    'queued',
    'running',
    'ended'
);

CREATE TYPE public.simulation_run_validity AS ENUM (
    'valid',
    'excluded_baseline',
    'excluded_infra',
    'excluded_provider_credit',
    'excluded_provider_refusal',
    'excluded_persona_failure',
    'excluded_never_reached_model'
);

CREATE TYPE public.simulation_signal_verdict AS ENUM (
    'done',
    'not_done',
    'unavailable'
);

CREATE TYPE public.simulation_stage AS ENUM (
    'preparing',
    'running',
    'finishing'
);

CREATE TYPE public.simulation_surface AS ENUM (
    'website',
    'docs',
    'api',
    'api_via_sdk',
    'sdk',
    'cli',
    'mcp_server',
    'web_app',
    'sign_up',
    'platform_app',
    'agent_skill',
    'extension',
    'other'
);

CREATE TYPE public.simulation_test_credential_kind AS ENUM (
    'api_key',
    'login',
    'emailed_code'
);

CREATE TYPE public.simulation_test_side AS ENUM (
    'a',
    'b'
);

CREATE TYPE public.user_status AS ENUM (
    'active',
    'disabled'
);

CREATE TYPE public.user_tour_status AS ENUM (
    'in_progress',
    'completed',
    'skipped'
);

CREATE TYPE public.workflow_attempt_diagnostic AS ENUM (
    'conflicting_terminal',
    'late_evidence',
    'late_start'
);

CREATE TYPE public.workflow_attempt_state AS ENUM (
    'pending',
    'completed',
    'failed',
    'unknown'
);

CREATE TYPE public.workflow_attention_reason AS ENUM (
    'known_good_failed',
    'gate_failed'
);

CREATE TYPE public.workflow_browser_setup AS ENUM (
    'playwright_mcp'
);

CREATE TYPE public.workflow_product_start AS ENUM (
    'none',
    'test_account',
    'sign_up',
    'seeded'
);

CREATE TYPE public.workflow_version_basis AS ENUM (
    'proven',
    'grounded',
    'goal_only'
);

CREATE TYPE public.workflow_version_status AS ENUM (
    'gating',
    'ready',
    'needs_attention',
    'superseded',
    'not_gated'
);

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE public.agent_readiness_scan_evidence (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    storage_key text NOT NULL,
    byte_count bigint NOT NULL,
    sha256 text NOT NULL,
    CONSTRAINT agent_readiness_scan_evidence_byte_count_check CHECK ((byte_count >= 0)),
    CONSTRAINT agent_readiness_scan_evidence_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.agent_readiness_scan_surfaces (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    surface_id text NOT NULL,
    kind public.agent_readiness_surface_kind NOT NULL,
    url text NOT NULL,
    "position" integer NOT NULL
);

CREATE TABLE public.agent_readiness_scans (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    state public.agent_readiness_scan_state NOT NULL,
    trigger public.agent_readiness_scan_trigger NOT NULL,
    requested_by uuid,
    worker_id text,
    budget_seconds integer,
    claimed_at timestamp with time zone,
    reported_at timestamp with time zone,
    coverage public.agent_readiness_coverage,
    collector_image text,
    collection_version text,
    chrome_version text,
    ending public.agent_readiness_scan_ending,
    ending_cause text,
    ended_at timestamp with time zone,
    score numeric(4,1),
    deleted_at timestamp with time zone,
    deleted_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    summary text,
    claim_key uuid,
    CONSTRAINT agent_readiness_scans_budget_check CHECK ((budget_seconds > 0)),
    CONSTRAINT agent_readiness_scans_claim_check CHECK ((((state = 'waiting'::public.agent_readiness_scan_state) = (claimed_at IS NULL)) AND ((claimed_at IS NULL) = (worker_id IS NULL)) AND ((claimed_at IS NULL) = (budget_seconds IS NULL)))),
    CONSTRAINT agent_readiness_scans_deletion_check CHECK ((((deleted_by IS NULL) OR (deleted_at IS NOT NULL)) AND ((deleted_at IS NULL) OR (state = 'ended'::public.agent_readiness_scan_state)))),
    CONSTRAINT agent_readiness_scans_ended_at_check CHECK (((ending IS NULL) = (ended_at IS NULL))),
    CONSTRAINT agent_readiness_scans_ending_check CHECK ((((state = ANY (ARRAY['scoring'::public.agent_readiness_scan_state, 'ended'::public.agent_readiness_scan_state])) = (ending IS NOT NULL)) AND ((ending IS NULL) = (ending_cause IS NULL)) AND ((state <> 'scoring'::public.agent_readiness_scan_state) OR (ending = 'finished'::public.agent_readiness_scan_ending)))),
    CONSTRAINT agent_readiness_scans_report_check CHECK (((reported_at IS NULL) OR (claimed_at IS NOT NULL))),
    CONSTRAINT agent_readiness_scans_requested_by_check CHECK (((trigger = 'scheduled'::public.agent_readiness_scan_trigger) = (requested_by IS NULL))),
    CONSTRAINT agent_readiness_scans_score_check CHECK ((((score IS NOT NULL) = ((state = 'ended'::public.agent_readiness_scan_state) AND (ending = 'finished'::public.agent_readiness_scan_ending))) AND ((score IS NULL) OR ((score >= (0)::numeric) AND (score <= (100)::numeric))))),
    CONSTRAINT agent_readiness_scans_worker_id_check CHECK (((worker_id IS NULL) OR ((worker_id = btrim(worker_id)) AND ((char_length(worker_id) >= 1) AND (char_length(worker_id) <= 255)))))
);

CREATE TABLE public.agent_readiness_setting_urls (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind public.agent_readiness_surface_kind NOT NULL,
    url text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT agent_readiness_setting_urls_kind_check CHECK ((kind <> 'website'::public.agent_readiness_surface_kind)),
    CONSTRAINT agent_readiness_setting_urls_url_check CHECK (((char_length(url) >= 1) AND (char_length(url) <= 2048)))
);

CREATE TABLE public.agent_readiness_settings (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    enabled boolean NOT NULL,
    interval_days integer NOT NULL,
    updated_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT agent_readiness_settings_interval_check CHECK ((interval_days > 0))
);

CREATE TABLE public.agent_tool_calls (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id text NOT NULL,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    surface public.agent_tool_surface NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    duration_ms double precision NOT NULL,
    method text NOT NULL,
    name text,
    service text,
    client_name text,
    client_version text,
    protocol text,
    user_agent text,
    client_class public.agent_tool_client_class NOT NULL,
    harness text,
    classifier_version smallint NOT NULL,
    session_id text,
    outcome public.agent_tool_outcome NOT NULL,
    http_status smallint,
    jsonrpc_error_code integer,
    error_type text,
    request_bytes bigint,
    response_bytes bigint,
    trace_id text,
    span_id text,
    verified boolean NOT NULL,
    settled_journey_id text,
    CONSTRAINT agent_tool_calls_bytes_check CHECK ((((request_bytes IS NULL) OR (request_bytes >= 0)) AND ((response_bytes IS NULL) OR (response_bytes >= 0)))),
    CONSTRAINT agent_tool_calls_duration_check CHECK ((duration_ms >= (0)::double precision)),
    CONSTRAINT agent_tool_calls_method_check CHECK (((char_length(method) >= 1) AND (char_length(method) <= 128)))
);

CREATE TABLE public.agent_tool_payloads (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id text NOT NULL,
    object_key text NOT NULL,
    request_offset bigint,
    request_length bigint,
    response_offset bigint,
    response_length bigint,
    request_truncated boolean NOT NULL,
    response_truncated boolean NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT agent_tool_payloads_object_key_check CHECK (((char_length(object_key) >= 1) AND (char_length(object_key) <= 1024))),
    CONSTRAINT agent_tool_payloads_request_range_check CHECK ((((request_offset IS NULL) = (request_length IS NULL)) AND ((request_offset IS NULL) OR ((request_offset >= 0) AND (request_length > 0))))),
    CONSTRAINT agent_tool_payloads_response_range_check CHECK ((((response_offset IS NULL) = (response_length IS NULL)) AND ((response_offset IS NULL) OR ((response_offset >= 0) AND (response_length > 0))))),
    CONSTRAINT agent_tool_payloads_some_part_check CHECK (((request_offset IS NOT NULL) OR (response_offset IS NOT NULL)))
);

CREATE TABLE public.api_keys (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    key_prefix text NOT NULL,
    key_hash text NOT NULL,
    permissions public.api_key_permission[] NOT NULL,
    created_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    revoked_by_user_id uuid,
    CONSTRAINT api_keys_check CHECK (((revoked_at IS NULL) OR (revoked_at >= created_at))),
    CONSTRAINT api_keys_check1 CHECK (((expires_at IS NULL) OR (expires_at > created_at))),
    CONSTRAINT api_keys_key_hash_check CHECK ((key_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT api_keys_key_prefix_check CHECK (((char_length(key_prefix) >= 8) AND (char_length(key_prefix) <= 32))),
    CONSTRAINT api_keys_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 120))),
    CONSTRAINT api_keys_permissions_check CHECK ((cardinality(permissions) > 0))
);

CREATE TABLE public.attempt_namespace_sources (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    namespace_id uuid NOT NULL,
    source_id uuid NOT NULL,
    role public.attempt_producer_role NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.attempt_namespaces (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT attempt_namespaces_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 120))))
);

CREATE TABLE public.audit_events (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid,
    actor_type public.audit_actor_type NOT NULL,
    actor_user_id uuid,
    actor_ref text,
    action text NOT NULL,
    resource_type text NOT NULL,
    resource_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    correlation_id uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    authority_user_id uuid,
    authentication_mode public.authentication_mode NOT NULL,
    resource_ref text,
    dedupe_key text,
    CONSTRAINT audit_events_action_check CHECK (((char_length(btrim(action)) >= 1) AND (char_length(btrim(action)) <= 120))),
    CONSTRAINT audit_events_attribution_check CHECK ((((actor_type = 'user'::public.audit_actor_type) AND (actor_user_id IS NOT NULL) AND (actor_ref IS NULL) AND (authority_user_id IS NOT NULL) AND (authority_user_id = actor_user_id) AND (authentication_mode = 'direct_user'::public.authentication_mode)) OR ((actor_type = 'support'::public.audit_actor_type) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (((authority_user_id IS NOT NULL) AND (authentication_mode = 'impersonated_user'::public.authentication_mode)) OR ((authority_user_id IS NULL) AND (authentication_mode = 'system'::public.authentication_mode)))) OR (((actor_type)::text = 'agent'::text) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (authority_user_id IS NOT NULL) AND (authentication_mode = 'claimed_agent'::public.authentication_mode)) OR ((actor_type = 'system'::public.audit_actor_type) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (authority_user_id IS NULL) AND (authentication_mode = 'system'::public.authentication_mode)) OR ((actor_type = 'external_auth'::public.audit_actor_type) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (authority_user_id IS NULL) AND (authentication_mode = 'external_auth'::public.authentication_mode)) OR (((actor_type)::text = 'app'::text) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (authority_user_id IS NOT NULL) AND ((authentication_mode)::text = 'connected_app'::text)) OR (((actor_type)::text = 'api_key'::text) AND (actor_user_id IS NULL) AND (actor_ref IS NOT NULL) AND ((char_length(btrim(actor_ref)) >= 1) AND (char_length(btrim(actor_ref)) <= 255)) AND (authority_user_id IS NULL) AND ((authentication_mode)::text = 'api_key'::text)))),
    CONSTRAINT audit_events_dedupe_key_check CHECK (((dedupe_key IS NULL) OR ((char_length(btrim(dedupe_key)) >= 1) AND (char_length(btrim(dedupe_key)) <= 255)))),
    CONSTRAINT audit_events_metadata_check CHECK ((jsonb_typeof(metadata) = 'object'::text)),
    CONSTRAINT audit_events_resource_identity_check CHECK ((((resource_id IS NULL) <> (resource_ref IS NULL)) AND ((resource_ref IS NULL) OR (((char_length(btrim(resource_ref)) >= 1) AND (char_length(btrim(resource_ref)) <= 1000)) AND (octet_length(resource_ref) <= 2000))))),
    CONSTRAINT audit_events_resource_type_check CHECK (((char_length(btrim(resource_type)) >= 1) AND (char_length(btrim(resource_type)) <= 80)))
);

CREATE TABLE public.auth_event_receipts (
    external_event_id text NOT NULL,
    event_type public.auth_event_type NOT NULL,
    org_id uuid,
    resource_type public.auth_sync_resource_type,
    resource_id uuid,
    event_created_at timestamp with time zone NOT NULL,
    resource_updated_at timestamp with time zone NOT NULL,
    event_precedence smallint NOT NULL,
    result public.auth_event_result NOT NULL,
    processed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT auth_event_receipts_event_precedence_check CHECK (((event_precedence >= 0) AND (event_precedence <= 100))),
    CONSTRAINT auth_event_receipts_external_event_id_check CHECK (((char_length(btrim(external_event_id)) >= 1) AND (char_length(btrim(external_event_id)) <= 255))),
    CONSTRAINT auth_event_receipts_resource_pair_check CHECK (((resource_type IS NULL) = (resource_id IS NULL)))
);

CREATE TABLE public.auth_sync_checkpoints (
    stream_name text NOT NULL,
    baseline_at timestamp with time zone NOT NULL,
    closed_through_at timestamp with time zone NOT NULL,
    window_start_at timestamp with time zone,
    window_end_at timestamp with time zone,
    external_cursor text,
    cursor_issued_at timestamp with time zone,
    lease_token uuid,
    lease_expires_at timestamp with time zone,
    version bigint DEFAULT 0 NOT NULL,
    last_succeeded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT auth_sync_checkpoints_closed_through_check CHECK ((closed_through_at >= baseline_at)),
    CONSTRAINT auth_sync_checkpoints_cursor_progress_check CHECK (((external_cursor IS NOT NULL) OR (cursor_issued_at IS NULL))),
    CONSTRAINT auth_sync_checkpoints_cursor_window_check CHECK (((external_cursor IS NULL) OR (window_start_at IS NOT NULL))),
    CONSTRAINT auth_sync_checkpoints_lease_pair_check CHECK (((lease_token IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT auth_sync_checkpoints_stream_name_check CHECK ((stream_name = 'auth_events'::text)),
    CONSTRAINT auth_sync_checkpoints_version_check CHECK ((version >= 0)),
    CONSTRAINT auth_sync_checkpoints_window_bounds_check CHECK (((window_start_at IS NULL) OR ((window_start_at >= baseline_at) AND (window_end_at > window_start_at) AND ((window_end_at - window_start_at) <= '30 days'::interval)))),
    CONSTRAINT auth_sync_checkpoints_window_pair_check CHECK (((window_start_at IS NULL) = (window_end_at IS NULL)))
);

CREATE TABLE public.auth_sync_operations (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid,
    action public.auth_sync_action NOT NULL,
    resource_type public.auth_sync_resource_type NOT NULL,
    resource_id uuid NOT NULL,
    status public.auth_sync_status DEFAULT 'pending'::public.auth_sync_status NOT NULL,
    initiator_type public.auth_sync_initiator_type NOT NULL,
    initiator_user_id uuid,
    initiator_ref text,
    idempotency_key text NOT NULL,
    request_hash bytea NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    lease_token uuid,
    lease_expires_at timestamp with time zone,
    last_error_code text,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    authority_user_id uuid,
    CONSTRAINT auth_sync_operations_action_resource_scope_check CHECK ((((action = ANY (ARRAY['organization_setup'::public.auth_sync_action, 'organization_rename'::public.auth_sync_action])) AND (resource_type = 'organization'::public.auth_sync_resource_type) AND (org_id IS NOT NULL)) OR ((action = ANY (ARRAY['membership_activate'::public.auth_sync_action, 'membership_promote'::public.auth_sync_action, 'membership_demote'::public.auth_sync_action, 'membership_deactivate'::public.auth_sync_action])) AND (resource_type = 'membership'::public.auth_sync_resource_type) AND (org_id IS NOT NULL)) OR ((action = ANY (ARRAY['invitation_issue'::public.auth_sync_action, 'invitation_accept'::public.auth_sync_action, 'invitation_decline'::public.auth_sync_action, 'invitation_revoke'::public.auth_sync_action, 'invitation_resend'::public.auth_sync_action])) AND (resource_type = 'invitation'::public.auth_sync_resource_type) AND (org_id IS NOT NULL)) OR ((action = 'user_disable'::public.auth_sync_action) AND (resource_type = 'user'::public.auth_sync_resource_type) AND (org_id IS NULL)))),
    CONSTRAINT auth_sync_operations_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT auth_sync_operations_idempotency_key_check CHECK (((char_length(idempotency_key) >= 1) AND (char_length(idempotency_key) <= 255))),
    CONSTRAINT auth_sync_operations_initiator_check CHECK ((((initiator_type = 'user'::public.auth_sync_initiator_type) AND (initiator_user_id IS NOT NULL) AND (initiator_ref IS NULL) AND (authority_user_id IS NOT NULL) AND (authority_user_id = initiator_user_id)) OR ((initiator_type = 'support'::public.auth_sync_initiator_type) AND (initiator_user_id IS NULL) AND (initiator_ref IS NOT NULL) AND ((char_length(btrim(initiator_ref)) >= 1) AND (char_length(btrim(initiator_ref)) <= 255))) OR (((initiator_type)::text = 'agent'::text) AND (initiator_user_id IS NULL) AND (initiator_ref IS NOT NULL) AND ((char_length(btrim(initiator_ref)) >= 1) AND (char_length(btrim(initiator_ref)) <= 255)) AND (authority_user_id IS NOT NULL)) OR ((initiator_type = 'system'::public.auth_sync_initiator_type) AND (initiator_user_id IS NULL) AND (initiator_ref IS NULL) AND (authority_user_id IS NULL)))),
    CONSTRAINT auth_sync_operations_lease_pair_check CHECK (((lease_token IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT auth_sync_operations_request_hash_check CHECK ((octet_length(request_hash) = 32)),
    CONSTRAINT auth_sync_operations_status_fields_check CHECK ((((status = 'pending'::public.auth_sync_status) AND (attempt_count = 0) AND (next_attempt_at IS NOT NULL) AND ((last_error_code IS NULL) OR ((char_length(btrim(last_error_code)) >= 1) AND (char_length(btrim(last_error_code)) <= 120)))) OR ((status = ANY (ARRAY['in_progress'::public.auth_sync_status, 'outcome_unknown'::public.auth_sync_status])) AND (attempt_count > 0) AND (next_attempt_at IS NOT NULL) AND ((last_error_code IS NULL) OR ((char_length(btrim(last_error_code)) >= 1) AND (char_length(btrim(last_error_code)) <= 120)))) OR ((status = 'succeeded'::public.auth_sync_status) AND (next_attempt_at IS NULL) AND (lease_token IS NULL) AND (lease_expires_at IS NULL) AND (last_error_code IS NULL)) OR ((status = 'failed'::public.auth_sync_status) AND (next_attempt_at IS NULL) AND (lease_token IS NULL) AND (lease_expires_at IS NULL) AND (last_error_code IS NOT NULL) AND ((char_length(btrim(last_error_code)) >= 1) AND (char_length(btrim(last_error_code)) <= 120)))))
);

CREATE TABLE public.brand_attempts (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    research_run_id uuid,
    kind public.brand_attempt_kind NOT NULL,
    product_key text,
    capability_key text,
    surface public.simulation_surface,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    result public.brand_attempt_result,
    stopped_by text,
    failure_cause text,
    report jsonb,
    record_prefix text,
    record_parts jsonb,
    model text NOT NULL,
    inngest_run_id text,
    CONSTRAINT brand_attempts_ended_check CHECK (((ended_at IS NULL) = (num_nonnulls(result, failure_cause) = 0))),
    CONSTRAINT brand_attempts_inngest_run_id_check CHECK (((inngest_run_id IS NULL) OR (btrim(inngest_run_id) <> ''::text))),
    CONSTRAINT brand_attempts_result_or_cause_check CHECK (((result IS NULL) OR (failure_cause IS NULL))),
    CONSTRAINT brand_attempts_stopped_by_check CHECK (((stopped_by IS NULL) OR (NOT (result IS DISTINCT FROM 'stopped'::public.brand_attempt_result))))
);

CREATE TABLE public.brand_capture_requests (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    research_run_id uuid NOT NULL,
    state public.brand_capture_request_state NOT NULL,
    urls jsonb NOT NULL,
    results jsonb,
    failure_cause text,
    claimed_at timestamp with time zone,
    ended_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    claim_key uuid,
    CONSTRAINT brand_capture_requests_claim_check CHECK ((((state <> 'waiting'::public.brand_capture_request_state) OR (claimed_at IS NULL)) AND ((state <> 'running'::public.brand_capture_request_state) OR (claimed_at IS NOT NULL)))),
    CONSTRAINT brand_capture_requests_ended_check CHECK (((state = 'ended'::public.brand_capture_request_state) = (ended_at IS NOT NULL))),
    CONSTRAINT brand_capture_requests_failure_cause_check CHECK (((failure_cause IS NULL) OR (btrim(failure_cause) <> ''::text))),
    CONSTRAINT brand_capture_requests_outcome_check CHECK ((((state = 'ended'::public.brand_capture_request_state) = ((results IS NOT NULL) OR (failure_cause IS NOT NULL))) AND ((results IS NULL) OR (failure_cause IS NULL)))),
    CONSTRAINT brand_capture_requests_results_array_check CHECK (((results IS NULL) OR (jsonb_typeof(results) = 'array'::text))),
    CONSTRAINT brand_capture_requests_urls_check CHECK (((jsonb_typeof(urls) = 'array'::text) AND (jsonb_array_length(urls) > 0)))
);

CREATE TABLE public.brand_captures (
    id uuid DEFAULT uuidv7() NOT NULL,
    url text NOT NULL,
    sha256 text NOT NULL,
    fetched_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    final_url text NOT NULL,
    read_by public.brand_capture_reader,
    CONSTRAINT brand_captures_final_url_check CHECK ((final_url ~ '^(https?|cli\+[a-z0-9]+)://'::text)),
    CONSTRAINT brand_captures_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT brand_captures_url_check CHECK ((url ~ '^(https?|cli\+[a-z0-9]+)://'::text))
);

CREATE TABLE public.brand_entities (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind public.brand_entity_kind NOT NULL,
    key text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT brand_entities_key_check CHECK (((key = btrim(key)) AND (key <> ''::text)))
);

CREATE TABLE public.brand_fact_evidence (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    fact_id uuid NOT NULL,
    origin public.brand_fact_origin NOT NULL,
    capture_id uuid,
    private_url text,
    private_sha256 text,
    private_fetched_at timestamp with time zone,
    simulation_run_id uuid,
    excerpt text,
    located boolean,
    provider text,
    research_confidence public.brand_research_confidence,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    attempt_id uuid,
    CONSTRAINT brand_fact_evidence_confidence_check CHECK (((research_confidence IS NULL) OR (origin = 'research'::public.brand_fact_origin))),
    CONSTRAINT brand_fact_evidence_excerpt_check CHECK (((excerpt IS NULL) = (located IS NULL))),
    CONSTRAINT brand_fact_evidence_one_source_check CHECK ((num_nonnulls(capture_id, private_url, simulation_run_id, attempt_id) =
CASE
    WHEN (origin = 'person'::public.brand_fact_origin) THEN 0
    ELSE 1
END)),
    CONSTRAINT brand_fact_evidence_private_set_check CHECK ((num_nonnulls(private_url, private_sha256, private_fetched_at) = ANY (ARRAY[0, 3]))),
    CONSTRAINT brand_fact_evidence_private_sha256_check CHECK (((private_sha256 IS NULL) OR (private_sha256 ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT brand_fact_evidence_private_url_check CHECK (((private_url IS NULL) OR (private_url ~ '^https?://'::text))),
    CONSTRAINT brand_fact_evidence_provider_check CHECK (((origin = 'research'::public.brand_fact_origin) = (provider IS NOT NULL))),
    CONSTRAINT brand_fact_evidence_run_origin_check CHECK (((origin = 'run'::public.brand_fact_origin) = (simulation_run_id IS NOT NULL)))
);

CREATE TABLE public.brand_facts (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    attribute public.brand_attribute NOT NULL,
    value jsonb NOT NULL,
    value_entity_id uuid,
    status public.brand_fact_status NOT NULL,
    status_changed_at timestamp with time zone NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT brand_facts_value_entity_self_check CHECK ((value_entity_id <> entity_id))
);

CREATE TABLE public.brand_research_answers (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    research_run_id uuid NOT NULL,
    question text NOT NULL,
    url text NOT NULL,
    sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT brand_research_answers_question_check CHECK ((btrim(question) <> ''::text)),
    CONSTRAINT brand_research_answers_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT brand_research_answers_url_check CHECK ((url ~ '^https?://'::text))
);

CREATE TABLE public.brand_research_job_pages (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    research_run_id uuid NOT NULL,
    job_key text NOT NULL,
    pages text[] NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT brand_research_job_pages_job_key_check CHECK ((btrim(job_key) <> ''::text))
);

CREATE TABLE public.brand_research_runs (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    trigger public.brand_research_trigger NOT NULL,
    sources jsonb,
    failure_cause text,
    started_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    ended_at timestamp with time zone,
    inngest_run_id text,
    reused_urls jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT brand_research_runs_ended_check CHECK (((ended_at IS NULL) OR (ended_at >= started_at))),
    CONSTRAINT brand_research_runs_failure_cause_check CHECK (((failure_cause IS NULL) OR (btrim(failure_cause) <> ''::text))),
    CONSTRAINT brand_research_runs_failure_ended_check CHECK (((failure_cause IS NULL) OR (ended_at IS NOT NULL))),
    CONSTRAINT brand_research_runs_inngest_run_id_check CHECK (((inngest_run_id IS NULL) OR (btrim(inngest_run_id) <> ''::text))),
    CONSTRAINT brand_research_runs_reused_urls_array_check CHECK ((jsonb_typeof(reused_urls) = 'array'::text)),
    CONSTRAINT brand_research_runs_sources_array_check CHECK ((jsonb_typeof(sources) = 'array'::text)),
    CONSTRAINT brand_research_runs_sources_ended_check CHECK (((sources IS NULL) = (ended_at IS NULL)))
);

CREATE TABLE public.brand_vault_versions (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.connected_app_auth_records (
    kind public.connected_app_auth_record_kind NOT NULL,
    id_hash bytea NOT NULL,
    payload jsonb NOT NULL,
    grant_id text,
    session_uid text,
    user_code text,
    consumed_at timestamp with time zone,
    last_polled_at timestamp with time zone,
    poll_interval_seconds integer,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT connected_app_auth_records_id_hash_check CHECK ((octet_length(id_hash) = 32)),
    CONSTRAINT connected_app_auth_records_polling_check CHECK (((kind = 'device_code'::public.connected_app_auth_record_kind) OR ((last_polled_at IS NULL) AND (poll_interval_seconds IS NULL)))),
    CONSTRAINT connected_app_auth_records_session_uid_check CHECK (((session_uid IS NULL) OR (kind = 'session'::public.connected_app_auth_record_kind))),
    CONSTRAINT connected_app_auth_records_user_code_check CHECK (((user_code IS NULL) OR (kind = 'device_code'::public.connected_app_auth_record_kind)))
);

CREATE TABLE public.connected_app_authorizations (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    consent_ref text NOT NULL,
    client_ref text NOT NULL,
    app_name text,
    interface public.connected_app_interface NOT NULL,
    first_used_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    last_used_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT connected_app_authorizations_app_name_check CHECK (((app_name IS NULL) OR ((char_length(btrim(app_name)) >= 1) AND (char_length(btrim(app_name)) <= 200)))),
    CONSTRAINT connected_app_authorizations_deletion_check CHECK (((deleted_by IS NULL) OR (deleted_at IS NOT NULL))),
    CONSTRAINT connected_app_authorizations_refs_check CHECK ((((char_length(btrim(consent_ref)) >= 1) AND (char_length(btrim(consent_ref)) <= 255)) AND ((char_length(btrim(client_ref)) >= 1) AND (char_length(btrim(client_ref)) <= 255))))
);

CREATE TABLE public.connector_accounts (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    client public.connector_client NOT NULL,
    account text NOT NULL,
    first_seen_day date NOT NULL,
    last_seen_day date NOT NULL,
    CONSTRAINT connector_accounts_account_check CHECK ((account ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT connector_accounts_check CHECK ((first_seen_day <= last_seen_day))
);

CREATE TABLE public.connector_inspections (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    requested_by uuid,
    platform public.plugin_platform NOT NULL,
    server_url text NOT NULL,
    surface_id uuid,
    credential public.simulation_test_credential_kind,
    state public.connector_inspection_state DEFAULT 'queued'::public.connector_inspection_state NOT NULL,
    runner_id text,
    lease_expires_at timestamp with time zone,
    outcome public.connector_inspection_outcome,
    results jsonb,
    tools jsonb,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    finished_at timestamp with time zone,
    trigger public.connector_inspection_trigger DEFAULT 'person'::public.connector_inspection_trigger NOT NULL,
    CONSTRAINT connector_inspections_ended_check CHECK ((((state = ANY (ARRAY['finished'::public.connector_inspection_state, 'could_not_run'::public.connector_inspection_state])) = (finished_at IS NOT NULL)) AND ((finished_at IS NOT NULL) = (outcome IS NOT NULL)) AND ((state = 'finished'::public.connector_inspection_state) = (outcome = 'inspected'::public.connector_inspection_outcome)) AND ((results IS NULL) OR (finished_at IS NOT NULL)) AND ((tools IS NULL) OR (results IS NOT NULL)))),
    CONSTRAINT connector_inspections_requested_by_check CHECK (((trigger = 'person'::public.connector_inspection_trigger) = (requested_by IS NOT NULL))),
    CONSTRAINT connector_inspections_running_check CHECK ((((state = 'running'::public.connector_inspection_state) = (runner_id IS NOT NULL)) AND ((runner_id IS NULL) = (lease_expires_at IS NULL))))
);

CREATE TABLE public.connector_oauth_clients (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    issuer text NOT NULL,
    client_id text NOT NULL,
    client_secret text,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.connector_tool_days (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    day date NOT NULL,
    client public.connector_client NOT NULL,
    method public.connector_tool_method NOT NULL,
    name text NOT NULL,
    calls bigint NOT NULL,
    answered bigint NOT NULL,
    tool_errors bigint NOT NULL,
    failures bigint NOT NULL,
    CONSTRAINT connector_tool_days_answered_check CHECK ((answered >= 0)),
    CONSTRAINT connector_tool_days_calls_check CHECK ((calls > 0)),
    CONSTRAINT connector_tool_days_check CHECK ((((answered + tool_errors) + failures) <= calls)),
    CONSTRAINT connector_tool_days_failures_check CHECK ((failures >= 0)),
    CONSTRAINT connector_tool_days_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 256))),
    CONSTRAINT connector_tool_days_tool_errors_check CHECK ((tool_errors >= 0))
);

CREATE TABLE public.connector_usage_cursors (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    source_id uuid NOT NULL,
    after_received_at timestamp with time zone,
    after_call_id uuid,
    counted_through timestamp with time zone NOT NULL,
    CONSTRAINT connector_usage_cursors_check CHECK (((after_received_at IS NULL) = (after_call_id IS NULL)))
);

CREATE TABLE public.connector_usage_days (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    day date NOT NULL,
    client public.connector_client NOT NULL,
    calls bigint NOT NULL,
    CONSTRAINT connector_usage_days_calls_check CHECK ((calls > 0))
);

CREATE TABLE public.conversation_events (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    kind public.conversation_event_kind NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.conversations (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.feedback_page_views (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    placement_id uuid NOT NULL,
    day date NOT NULL,
    views integer NOT NULL,
    CONSTRAINT feedback_page_views_views_check CHECK ((views > 0))
);

CREATE TABLE public.feedback_placements (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    label text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT feedback_placements_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT feedback_placements_label_check CHECK ((label ~ '^[a-z0-9][a-z0-9_-]{0,63}$'::text))
);

CREATE TABLE public.feedback_projects (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    invitation text,
    status public.feedback_project_status DEFAULT 'accepting'::public.feedback_project_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    signed_only boolean DEFAULT false NOT NULL,
    suspended_at timestamp with time zone,
    reports_per_hour integer,
    reports_per_day integer,
    surfaces public.feedback_surface[] DEFAULT '{}'::public.feedback_surface[] NOT NULL,
    CONSTRAINT feedback_projects_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT feedback_projects_invitation_check CHECK (((invitation IS NULL) OR ((invitation = btrim(invitation)) AND ((char_length(invitation) >= 1) AND (char_length(invitation) <= 300))))),
    CONSTRAINT feedback_projects_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 200)))),
    CONSTRAINT feedback_projects_reports_per_day_check CHECK (((reports_per_day IS NULL) OR (reports_per_day > 0))),
    CONSTRAINT feedback_projects_reports_per_hour_check CHECK (((reports_per_hour IS NULL) OR (reports_per_hour > 0))),
    CONSTRAINT feedback_projects_slug_check CHECK ((slug ~ '^[a-z][a-z0-9-]{2,39}$'::text))
);

CREATE TABLE public.feedback_refusals (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    window_start timestamp with time zone NOT NULL,
    refused integer NOT NULL,
    CONSTRAINT feedback_refusals_refused_check CHECK ((refused > 0))
);

CREATE TABLE public.feedback_report_redactions (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    report_id uuid NOT NULL,
    kind public.feedback_redaction_kind NOT NULL
);

CREATE TABLE public.feedback_reports (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    observation text NOT NULL,
    observation_sha256 bytea NOT NULL,
    goal text,
    outcome public.feedback_outcome,
    category public.feedback_category,
    reference text,
    surface public.feedback_surface,
    product_version text,
    request_reference text,
    agent text,
    invite text,
    route public.feedback_route NOT NULL,
    provenance public.feedback_provenance NOT NULL,
    repeat_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    metadata jsonb,
    is_test boolean DEFAULT false NOT NULL,
    CONSTRAINT feedback_reports_agent_check CHECK (((agent IS NULL) OR ((char_length(agent) >= 1) AND (char_length(agent) <= 200)))),
    CONSTRAINT feedback_reports_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT feedback_reports_goal_check CHECK (((goal IS NULL) OR ((char_length(goal) >= 1) AND (char_length(goal) <= 500)))),
    CONSTRAINT feedback_reports_invite_check CHECK (((invite IS NULL) OR ((char_length(invite) >= 1) AND (char_length(invite) <= 64)))),
    CONSTRAINT feedback_reports_metadata_check CHECK (((metadata IS NULL) OR ((jsonb_typeof(metadata) = 'object'::text) AND (octet_length((metadata)::text) <= 4096)))),
    CONSTRAINT feedback_reports_observation_check CHECK (((char_length(observation) >= 1) AND (char_length(observation) <= 4000))),
    CONSTRAINT feedback_reports_observation_sha256_check CHECK ((octet_length(observation_sha256) = 32)),
    CONSTRAINT feedback_reports_product_version_check CHECK (((product_version IS NULL) OR ((char_length(product_version) >= 1) AND (char_length(product_version) <= 64)))),
    CONSTRAINT feedback_reports_reference_check CHECK (((reference IS NULL) OR ((char_length(reference) >= 1) AND (char_length(reference) <= 200)))),
    CONSTRAINT feedback_reports_repeat_count_check CHECK ((repeat_count >= 0)),
    CONSTRAINT feedback_reports_request_reference_check CHECK (((request_reference IS NULL) OR ((char_length(request_reference) >= 1) AND (char_length(request_reference) <= 128))))
);

CREATE TABLE public.feedback_signing_secrets (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    secret text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    CONSTRAINT feedback_signing_secrets_revocation_pair_check CHECK (((revoked_at IS NULL) = (revoked_by IS NULL))),
    CONSTRAINT feedback_signing_secrets_secret_check CHECK (((char_length(secret) >= 32) AND (char_length(secret) <= 128)))
);

CREATE TABLE public.feedback_slugs (
    slug text NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT feedback_slugs_slug_check CHECK ((slug ~ '^[a-z][a-z0-9-]{2,39}$'::text))
);

CREATE TABLE public.integration_connections (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    provider public.integration_provider NOT NULL,
    external_id text NOT NULL,
    external_name text NOT NULL,
    access_token text,
    refresh_token text,
    access_token_expires_at timestamp with time zone,
    status public.integration_connection_status DEFAULT 'connected'::public.integration_connection_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    ended_by_reason public.integration_end_reason,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    alert_channel_id text,
    alert_channel_name text,
    CONSTRAINT integration_connections_alert_channel_check CHECK ((((alert_channel_id IS NULL) = (alert_channel_name IS NULL)) AND ((alert_channel_id IS NULL) OR (provider = 'slack'::public.integration_provider)))),
    CONSTRAINT integration_connections_credentials_check CHECK (((status = 'disconnected'::public.integration_connection_status) OR ((provider = 'github'::public.integration_provider) AND (access_token IS NULL) AND (refresh_token IS NULL) AND (access_token_expires_at IS NULL)) OR ((provider = 'slack'::public.integration_provider) AND (access_token IS NOT NULL) AND (refresh_token IS NULL) AND (access_token_expires_at IS NULL)) OR ((provider = 'linear'::public.integration_provider) AND (access_token IS NOT NULL) AND (refresh_token IS NOT NULL) AND (access_token_expires_at IS NOT NULL)))),
    CONSTRAINT integration_connections_ended_by_check CHECK (((status <> 'disconnected'::public.integration_connection_status) OR ((ended_by_reason = 'admin'::public.integration_end_reason) = (status_changed_by IS NOT NULL)))),
    CONSTRAINT integration_connections_ended_check CHECK ((((status = 'disconnected'::public.integration_connection_status) = (ended_by_reason IS NOT NULL)) AND ((status <> 'disconnected'::public.integration_connection_status) OR ((access_token IS NULL) AND (refresh_token IS NULL) AND (access_token_expires_at IS NULL))))),
    CONSTRAINT integration_connections_external_id_check CHECK (((char_length(external_id) >= 1) AND (char_length(external_id) <= 255))),
    CONSTRAINT integration_connections_external_name_check CHECK (((char_length(external_name) >= 1) AND (char_length(external_name) <= 255))),
    CONSTRAINT integration_connections_paused_check CHECK (((status <> 'paused'::public.integration_connection_status) OR (provider = 'github'::public.integration_provider)))
);

CREATE TABLE public.journey_alert_outcomes (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    journey_id text NOT NULL,
    kind public.journey_alert_outcome_kind NOT NULL,
    workflow_id uuid,
    workflow_version_id uuid,
    result public.journey_alert_result,
    stop_id uuid,
    answer text,
    ended_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT journey_alert_outcomes_job_check CHECK ((((kind = 'job'::public.journey_alert_outcome_kind) = (workflow_id IS NOT NULL)) AND ((workflow_id IS NULL) = (workflow_version_id IS NULL)) AND ((workflow_id IS NULL) = (result IS NULL)))),
    CONSTRAINT journey_alert_outcomes_stop_check CHECK ((((COALESCE((result = 'stopped'::public.journey_alert_result), false) OR (kind = 'outside'::public.journey_alert_outcome_kind)) = (stop_id IS NOT NULL)) AND ((stop_id IS NULL) = (answer IS NULL))))
);

CREATE TABLE public.journey_alert_stops (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind public.journey_alert_stop_kind NOT NULL,
    workflow_id uuid,
    stop_key text NOT NULL,
    entry_surface public.journey_alert_entry_surface,
    first_journey_id text NOT NULL,
    first_seen_at timestamp with time zone NOT NULL,
    slack_state public.journey_alert_slack_state DEFAULT 'not_sent'::public.journey_alert_slack_state NOT NULL,
    slack_channel_id text,
    slack_ts text,
    replay_state public.journey_alert_replay_state,
    replay_reason public.journey_alert_replay_reason,
    replay_run_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    replay_explanation jsonb,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    state public.journey_alert_stop_state DEFAULT 'open'::public.journey_alert_stop_state NOT NULL,
    muted boolean DEFAULT false NOT NULL,
    CONSTRAINT journey_alert_stops_kind_check CHECK ((((kind = 'job'::public.journey_alert_stop_kind) = (workflow_id IS NOT NULL)) AND ((kind = 'job'::public.journey_alert_stop_kind) = (entry_surface IS NULL)))),
    CONSTRAINT journey_alert_stops_replay_check CHECK ((COALESCE((replay_state = 'not_possible'::public.journey_alert_replay_state), false) = (replay_reason IS NOT NULL))),
    CONSTRAINT journey_alert_stops_slack_check CHECK ((((slack_state = 'sent'::public.journey_alert_slack_state) = (slack_channel_id IS NOT NULL)) AND ((slack_channel_id IS NULL) = (slack_ts IS NULL))))
);

CREATE TABLE public.journey_browser_fingerprints (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    fingerprint_id text NOT NULL,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    tab_id text NOT NULL,
    page_event_id text NOT NULL,
    components jsonb NOT NULL,
    CONSTRAINT journey_browser_fingerprints_ids_check CHECK ((((char_length(fingerprint_id) >= 1) AND (char_length(fingerprint_id) <= 256)) AND ((char_length(tab_id) >= 1) AND (char_length(tab_id) <= 256)) AND ((char_length(page_event_id) >= 1) AND (char_length(page_event_id) <= 256))))
);

CREATE TABLE public.journey_browser_frames (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    batch_id text NOT NULL,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    tab_id text NOT NULL,
    page_event_id text NOT NULL,
    frames jsonb NOT NULL,
    frame_count integer NOT NULL,
    first_ms double precision NOT NULL,
    last_ms double precision NOT NULL,
    CONSTRAINT journey_browser_frames_ids_check CHECK ((((char_length(batch_id) >= 1) AND (char_length(batch_id) <= 256)) AND ((char_length(tab_id) >= 1) AND (char_length(tab_id) <= 256)) AND ((char_length(page_event_id) >= 1) AND (char_length(page_event_id) <= 256)))),
    CONSTRAINT journey_browser_frames_span_check CHECK (((frame_count >= 1) AND (first_ms <= last_ms)))
);

CREATE TABLE public.journey_events (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id text NOT NULL,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    surface public.journey_surface NOT NULL,
    start_ms double precision NOT NULL,
    event jsonb NOT NULL,
    CONSTRAINT journey_events_event_id_check CHECK (((char_length(event_id) >= 1) AND (char_length(event_id) <= 256))),
    CONSTRAINT journey_events_hash_key_id_check CHECK ((event ? 'hashKeyId'::text))
);

CREATE TABLE public.journey_ingest_calls (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    source_id uuid NOT NULL,
    component_name text NOT NULL,
    component_version text NOT NULL,
    received_at timestamp with time zone NOT NULL,
    accepted integer NOT NULL,
    duplicates integer NOT NULL,
    linked_run_id uuid,
    frame_batches integer DEFAULT 0 NOT NULL,
    fingerprints integer DEFAULT 0 NOT NULL,
    span_records integer DEFAULT 0 NOT NULL,
    log_records integer DEFAULT 0 NOT NULL,
    unknown_fields integer DEFAULT 0 NOT NULL,
    payloads_dropped integer DEFAULT 0 NOT NULL,
    crawler_events integer DEFAULT 0 NOT NULL,
    CONSTRAINT journey_ingest_calls_browser_counts_check CHECK (((frame_batches >= 0) AND (fingerprints >= 0))),
    CONSTRAINT journey_ingest_calls_component_check CHECK ((((char_length(component_name) >= 1) AND (char_length(component_name) <= 120)) AND ((char_length(component_version) >= 1) AND (char_length(component_version) <= 64)))),
    CONSTRAINT journey_ingest_calls_counts_check CHECK (((accepted >= 0) AND (duplicates >= 0))),
    CONSTRAINT journey_ingest_calls_crawler_events_check CHECK (((crawler_events >= 0) AND (crawler_events <= accepted))),
    CONSTRAINT journey_ingest_calls_payloads_dropped_check CHECK ((payloads_dropped >= 0)),
    CONSTRAINT journey_ingest_calls_telemetry_counts_check CHECK (((span_records >= 0) AND (log_records >= 0)))
);

CREATE TABLE public.journey_ingest_daily_counts (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    accepted_events bigint NOT NULL,
    accepted_calls bigint NOT NULL,
    rolled_up_at timestamp with time zone NOT NULL
);

CREATE TABLE public.journey_linking_coverage (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    surface public.journey_surface NOT NULL,
    state public.journey_coverage_state NOT NULL,
    events integer NOT NULL,
    sources integer NOT NULL,
    CONSTRAINT journey_linking_coverage_counts_check CHECK (((events >= 0) AND (sources >= 0))),
    CONSTRAINT journey_linking_coverage_state_check CHECK ((((state = 'receiving'::public.journey_coverage_state) = (events > 0)) AND ((state = 'not_observable'::public.journey_coverage_state) = ((events = 0) AND (sources = 0)))))
);

CREATE TABLE public.journey_linking_revisions (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    kind public.journey_revision_kind NOT NULL,
    journey_id text NOT NULL,
    related_journey_ids text[] NOT NULL,
    events integer NOT NULL,
    CONSTRAINT journey_linking_revisions_events_check CHECK ((events >= 1))
);

CREATE TABLE public.journey_linking_runs (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone NOT NULL,
    window_minutes integer NOT NULL,
    settled_before timestamp with time zone NOT NULL,
    events integer NOT NULL,
    new_events integer NOT NULL,
    reopened_journeys integer NOT NULL,
    journeys integer NOT NULL,
    config jsonb NOT NULL,
    model text,
    commit_sha text,
    inference jsonb,
    quality jsonb NOT NULL,
    telemetry jsonb,
    refusal public.journey_link_refusal,
    CONSTRAINT journey_linking_runs_counts_check CHECK (((events >= 0) AND ((new_events >= 0) AND (new_events <= events)) AND (reopened_journeys >= 0) AND (journeys >= 0))),
    CONSTRAINT journey_linking_runs_times_check CHECK (((finished_at >= started_at) AND (settled_before <= started_at)))
);

CREATE TABLE public.journey_sources (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind public.journey_source_kind NOT NULL,
    label text NOT NULL,
    surfaces public.journey_surface[] DEFAULT '{}'::public.journey_surface[] NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    last_seen_at timestamp with time zone,
    secret_sha256 text NOT NULL,
    secret_hint text NOT NULL,
    public_key text,
    payload_capture boolean DEFAULT false NOT NULL,
    CONSTRAINT journey_sources_label_check CHECK (((label = btrim(label)) AND ((char_length(label) >= 1) AND (char_length(label) <= 120)))),
    CONSTRAINT journey_sources_public_key_check CHECK ((((kind = 'browser'::public.journey_source_kind) = (public_key IS NOT NULL)) AND ((public_key IS NULL) OR ((char_length(public_key) >= 32) AND (char_length(public_key) <= 128))))),
    CONSTRAINT journey_sources_revocation_pair_check CHECK ((((revoked_by IS NULL) OR (revoked_at IS NOT NULL)) AND ((revoked_at IS NULL) OR (revoked_by IS NOT NULL) OR ((kind)::text = 'hosted_mcp'::text)))),
    CONSTRAINT journey_sources_secret_hint_check CHECK ((char_length(secret_hint) = 4)),
    CONSTRAINT journey_sources_secret_sha256_check CHECK ((secret_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.journey_telemetry_logs (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    record_id text NOT NULL,
    trace_id text,
    span_id text,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    received_at timestamp with time zone NOT NULL,
    record jsonb NOT NULL,
    CONSTRAINT journey_telemetry_logs_record_id_check CHECK (((char_length(record_id) >= 1) AND (char_length(record_id) <= 256))),
    CONSTRAINT journey_telemetry_logs_span_context_check CHECK (((span_id IS NULL) OR (trace_id IS NOT NULL))),
    CONSTRAINT journey_telemetry_logs_span_id_check CHECK ((span_id ~ '^[0-9a-f]{16}$'::text)),
    CONSTRAINT journey_telemetry_logs_trace_id_check CHECK ((trace_id ~ '^[0-9a-f]{32}$'::text))
);

CREATE TABLE public.journey_telemetry_spans (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    trace_id text NOT NULL,
    span_id text NOT NULL,
    source_id uuid NOT NULL,
    call_id uuid NOT NULL,
    received_at timestamp with time zone NOT NULL,
    record jsonb NOT NULL,
    CONSTRAINT journey_telemetry_spans_span_id_check CHECK ((span_id ~ '^[0-9a-f]{16}$'::text)),
    CONSTRAINT journey_telemetry_spans_trace_id_check CHECK ((trace_id ~ '^[0-9a-f]{32}$'::text))
);

CREATE TABLE public.journey_telemetry_work (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    call_id uuid NOT NULL,
    trace_id text NOT NULL,
    records integer NOT NULL,
    linked_run_id uuid,
    CONSTRAINT journey_telemetry_work_records_check CHECK ((records > 0)),
    CONSTRAINT journey_telemetry_work_trace_id_check CHECK (((trace_id = ''::text) OR (trace_id ~ '^[0-9a-f]{32}$'::text)))
);

CREATE TABLE public.linked_journey_keys (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    journey_id text NOT NULL,
    key_sha256 text NOT NULL,
    CONSTRAINT linked_journey_keys_key_sha256_check CHECK ((key_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.linked_journey_members (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id text NOT NULL,
    journey_id text NOT NULL,
    state public.journey_member_state NOT NULL
);

CREATE TABLE public.linked_journeys (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    id text NOT NULL,
    run_id uuid NOT NULL,
    anchor_event_id text NOT NULL,
    anchor_basis public.journey_anchor_basis NOT NULL,
    events integer NOT NULL,
    proven integer NOT NULL,
    inferred integer NOT NULL,
    ambiguous integer NOT NULL,
    start_ms double precision NOT NULL,
    end_ms double precision NOT NULL,
    last_received_at timestamp with time zone NOT NULL,
    surfaces public.journey_surface[] NOT NULL,
    detail jsonb NOT NULL,
    entry_event_id text NOT NULL,
    actor_kind public.journey_actor_kind NOT NULL,
    actor_name text,
    actor_basis public.journey_actor_basis,
    actor_signed_in boolean NOT NULL,
    actor_harness text,
    actor_model text,
    diagnostic_only boolean DEFAULT false NOT NULL,
    first_received_at timestamp with time zone,
    CONSTRAINT linked_journeys_actor_check CHECK ((((actor_kind = 'unknown'::public.journey_actor_kind) = (actor_basis IS NULL)) AND ((actor_kind <> 'person'::public.journey_actor_kind) OR (actor_name IS NULL)))),
    CONSTRAINT linked_journeys_counts_check CHECK (((events >= 1) AND (proven >= 0) AND (inferred >= 0) AND (ambiguous >= 0) AND (((proven + inferred) + ambiguous) = events))),
    CONSTRAINT linked_journeys_span_check CHECK ((end_ms >= start_ms))
);

CREATE TABLE public.model_spend (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    feature public.model_spend_feature NOT NULL,
    source public.model_spend_source NOT NULL,
    call_id text NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    estimated_usd numeric,
    billed_usd numeric,
    resource_type public.model_spend_resource_type,
    resource_id uuid,
    CONSTRAINT model_spend_resource_pair_check CHECK (((resource_type IS NULL) = (resource_id IS NULL)))
);

CREATE TABLE public.onboarding (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    step public.onboarding_step NOT NULL,
    failure_code text,
    started_by uuid NOT NULL,
    step_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    step_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    notice_dismissed_at timestamp with time zone,
    get_started_closed_at timestamp with time zone,
    sign_up_ask_dismissed_at timestamp with time zone,
    CONSTRAINT onboarding_notice_done_check CHECK (((notice_dismissed_at IS NULL) OR (step = 'done'::public.onboarding_step)))
);

CREATE TABLE public.organization_invitations (
    id uuid DEFAULT uuidv7() NOT NULL,
    external_auth_id text,
    org_id uuid NOT NULL,
    email text NOT NULL,
    role public.organization_role NOT NULL,
    status public.invitation_status DEFAULT 'issuing'::public.invitation_status NOT NULL,
    invited_by uuid NOT NULL,
    expires_at timestamp with time zone,
    supersedes_invitation_id uuid,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    directory_accepted_at timestamp with time zone,
    CONSTRAINT organization_invitations_email_check CHECK (((email = lower(btrim(email))) AND ((char_length(email) >= 1) AND (char_length(email) <= 254)))),
    CONSTRAINT organization_invitations_external_auth_id_check CHECK (((external_auth_id IS NULL) OR ((char_length(btrim(external_auth_id)) >= 1) AND (char_length(btrim(external_auth_id)) <= 255)))),
    CONSTRAINT organization_invitations_issued_state_check CHECK (((status = ANY (ARRAY['issuing'::public.invitation_status, 'failed'::public.invitation_status])) OR ((external_auth_id IS NOT NULL) AND (expires_at IS NOT NULL)))),
    CONSTRAINT organization_invitations_not_self_superseding_check CHECK (((supersedes_invitation_id IS NULL) OR (supersedes_invitation_id <> id))),
    CONSTRAINT organization_invitations_pending_expiry_check CHECK (((status <> 'pending'::public.invitation_status) OR (expires_at = (status_changed_at + '14 days'::interval))))
);

CREATE TABLE public.organization_memberships (
    id uuid DEFAULT uuidv7() NOT NULL,
    external_auth_id text NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.organization_role NOT NULL,
    status public.membership_status DEFAULT 'active'::public.membership_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    journey_alert_emails boolean DEFAULT true NOT NULL,
    alerts_seen_at timestamp with time zone,
    CONSTRAINT organization_memberships_external_auth_id_check CHECK (((char_length(btrim(external_auth_id)) >= 1) AND (char_length(btrim(external_auth_id)) <= 255)))
);

CREATE TABLE public.organization_provider_credentials (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    provider text NOT NULL,
    base_url text,
    secret text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT organization_provider_credentials_base_url_check CHECK (((base_url IS NULL) OR ((char_length(btrim(base_url)) >= 1) AND (char_length(btrim(base_url)) <= 512)))),
    CONSTRAINT organization_provider_credentials_check CHECK (((deleted_at IS NULL) = (secret IS NOT NULL))),
    CONSTRAINT organization_provider_credentials_check1 CHECK (((deleted_at IS NULL) OR (base_url IS NULL))),
    CONSTRAINT organization_provider_credentials_check2 CHECK (((provider <> 'cursor'::text) OR (base_url IS NULL))),
    CONSTRAINT organization_provider_credentials_check3 CHECK (((deleted_at IS NULL) OR (deleted_at >= created_at))),
    CONSTRAINT organization_provider_credentials_provider_check CHECK ((provider = ANY (ARRAY['anthropic'::text, 'openai'::text, 'google'::text, 'xai'::text, 'deepseek'::text, 'meta'::text, 'cursor'::text])))
);

CREATE TABLE public.organizations (
    id uuid DEFAULT uuidv7() NOT NULL,
    external_auth_id text,
    name text NOT NULL,
    status public.organization_status DEFAULT 'pending_setup'::public.organization_status NOT NULL,
    created_by uuid NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    agent_access_enabled boolean DEFAULT true NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT organizations_external_auth_id_check CHECK (((external_auth_id IS NULL) OR ((char_length(btrim(external_auth_id)) >= 1) AND (char_length(btrim(external_auth_id)) <= 255)))),
    CONSTRAINT organizations_external_auth_state_check CHECK (((status = 'pending_setup'::public.organization_status) OR (deleted_at IS NOT NULL) OR (external_auth_id IS NOT NULL))),
    CONSTRAINT organizations_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 120))))
);

CREATE TABLE public.plugin_bindings (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    source_id uuid NOT NULL,
    release_id uuid,
    environment public.plugin_environment NOT NULL,
    deployment_ref text NOT NULL,
    server_url text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.plugin_performance_runs (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    revision integer NOT NULL,
    prior_run_id uuid,
    state public.plugin_performance_run_state NOT NULL,
    evaluation_as_of timestamp with time zone NOT NULL,
    evaluator_version integer NOT NULL,
    input_work_ids uuid[] NOT NULL,
    evidence_event_ids text[] NOT NULL,
    tracking_version_ids uuid[] NOT NULL,
    attempts integer NOT NULL,
    diagnostic text,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    evidence_count integer,
    evidence_sha256 text
);

CREATE TABLE public.plugin_projection_work (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    namespace_id uuid NOT NULL,
    environment public.plugin_environment NOT NULL,
    hash_key_id text NOT NULL,
    operation_hash text NOT NULL,
    event_id text,
    work_key text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    processed_run_id uuid,
    created_xid xid8 DEFAULT pg_current_xact_id() NOT NULL
);

CREATE TABLE public.plugin_releases (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plugin_id uuid NOT NULL,
    label text NOT NULL,
    artifact_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT plugin_releases_artifact_sha256_check CHECK ((artifact_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.plugins (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    platform public.plugin_platform NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    mcp_surface_id uuid
);

CREATE TABLE public.pr_checks (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    repository text NOT NULL,
    repository_id bigint NOT NULL,
    pr_number integer NOT NULL,
    pr_title text NOT NULL,
    head_sha text NOT NULL,
    base_ref text NOT NULL,
    base_sha text NOT NULL,
    github_check_run_id bigint,
    state public.pr_check_state NOT NULL,
    conclusion public.pr_check_conclusion,
    reason public.pr_check_reason,
    surfaces jsonb,
    builds jsonb,
    changed jsonb,
    entries jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT pr_checks_conclusion_check CHECK (((state = 'ended'::public.pr_check_state) = (conclusion IS NOT NULL))),
    CONSTRAINT pr_checks_documents_check CHECK ((((surfaces IS NULL) OR (jsonb_typeof(surfaces) = 'array'::text)) AND ((builds IS NULL) OR (jsonb_typeof(builds) = 'array'::text)) AND ((changed IS NULL) OR (jsonb_typeof(changed) = 'array'::text)) AND ((entries IS NULL) OR (jsonb_typeof(entries) = 'array'::text)))),
    CONSTRAINT pr_checks_ended_at_check CHECK (((state = 'ended'::public.pr_check_state) = (ended_at IS NOT NULL))),
    CONSTRAINT pr_checks_pr_number_check CHECK ((pr_number > 0)),
    CONSTRAINT pr_checks_reason_check CHECK (((reason IS NULL) OR (conclusion = ANY (ARRAY['neutral'::public.pr_check_conclusion, 'skipped'::public.pr_check_conclusion])))),
    CONSTRAINT pr_checks_sha_check CHECK (((head_sha ~ '^[0-9a-f]{40}$'::text) AND (base_sha ~ '^[0-9a-f]{40}$'::text)))
);

CREATE TABLE public.recommendations (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    surface public.simulation_surface NOT NULL,
    place text NOT NULL,
    stage public.recommendation_stage NOT NULL,
    first_seen_at timestamp with time zone NOT NULL,
    last_seen_at timestamp with time zone NOT NULL,
    last_pass jsonb NOT NULL,
    observations jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    what_happened public.recommendation_what_happened NOT NULL,
    cause public.recommendation_cause,
    scenario_id uuid,
    truth jsonb,
    edit jsonb,
    status public.recommendation_status DEFAULT 'open'::public.recommendation_status NOT NULL,
    status_set_by jsonb NOT NULL,
    status_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    status_changed_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    came_back boolean DEFAULT false NOT NULL,
    muted_reason text,
    place_changed_at timestamp with time zone,
    CONSTRAINT recommendations_ask_check CHECK (((scenario_id IS NOT NULL) = (stage = ANY (ARRAY['find'::public.recommendation_stage, 'choose'::public.recommendation_stage])))),
    CONSTRAINT recommendations_came_back_check CHECK (((NOT came_back) OR (status = 'open'::public.recommendation_status))),
    CONSTRAINT recommendations_documents_check CHECK ((((truth IS NULL) OR (jsonb_typeof(truth) = 'object'::text)) AND ((edit IS NULL) OR (jsonb_typeof(edit) = 'object'::text)) AND (jsonb_typeof(status_set_by) = 'object'::text))),
    CONSTRAINT recommendations_last_pass_check CHECK ((jsonb_typeof(last_pass) = 'object'::text)),
    CONSTRAINT recommendations_muted_check CHECK (((muted_reason IS NULL) OR ((status = 'muted'::public.recommendation_status) AND (char_length(muted_reason) >= 1)))),
    CONSTRAINT recommendations_observations_check CHECK (((jsonb_typeof(observations) = 'array'::text) AND (jsonb_array_length(observations) >= 1))),
    CONSTRAINT recommendations_place_check CHECK ((char_length(place) >= 1)),
    CONSTRAINT recommendations_seen_check CHECK ((first_seen_at <= last_seen_at)),
    CONSTRAINT recommendations_truth_check CHECK (((truth IS NULL) OR (stage = ANY (ARRAY['find'::public.recommendation_stage, 'choose'::public.recommendation_stage]))))
);

CREATE TABLE public.scenario_agent_models (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scenario_id uuid NOT NULL,
    agent_model_id uuid NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.scenario_tags (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scenario_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.scenario_versions (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    scenario_id uuid NOT NULL,
    version integer NOT NULL,
    ask_text text NOT NULL,
    persona text,
    source_url text,
    model text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    judge_instructions text,
    CONSTRAINT scenario_versions_ask_text_check CHECK (((ask_text = btrim(ask_text)) AND ((char_length(ask_text) >= 1) AND (char_length(ask_text) <= 4000)))),
    CONSTRAINT scenario_versions_judge_instructions_check CHECK (((judge_instructions IS NULL) OR ((char_length(btrim(judge_instructions)) >= 1) AND (char_length(btrim(judge_instructions)) <= 4000)))),
    CONSTRAINT scenario_versions_model_check CHECK (((model IS NULL) OR ((model = btrim(model)) AND (char_length(model) >= 1)))),
    CONSTRAINT scenario_versions_persona_check CHECK (((persona IS NULL) OR ((persona = btrim(persona)) AND (char_length(persona) >= 1)))),
    CONSTRAINT scenario_versions_source_url_check CHECK (((source_url IS NULL) OR (source_url ~ '^https?://'::text))),
    CONSTRAINT scenario_versions_version_check CHECK ((version >= 1))
);

CREATE TABLE public.scenarios (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    product_key text NOT NULL,
    workflow_id uuid,
    topic_id uuid NOT NULL,
    kind public.scenario_kind NOT NULL,
    competitor_key text,
    held_out boolean DEFAULT false NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    rank integer,
    situation_key text,
    browser_setup public.workflow_browser_setup DEFAULT 'playwright_mcp'::public.workflow_browser_setup,
    paused_at timestamp with time zone,
    surface public.simulation_surface,
    starter_mode public.scenario_starter_mode DEFAULT 'auto'::public.scenario_starter_mode NOT NULL,
    starter_repository_id uuid,
    CONSTRAINT scenarios_competitor_check CHECK (((kind = 'head_to_head'::public.scenario_kind) = (competitor_key IS NOT NULL))),
    CONSTRAINT scenarios_competitor_key_check CHECK (((competitor_key IS NULL) OR (char_length(competitor_key) >= 1))),
    CONSTRAINT scenarios_product_key_check CHECK ((char_length(product_key) >= 1)),
    CONSTRAINT scenarios_rank_check CHECK (((rank IS NULL) OR (rank >= 1))),
    CONSTRAINT scenarios_situation_key_check CHECK (((situation_key IS NULL) OR (char_length(situation_key) >= 1))),
    CONSTRAINT scenarios_standalone_surface_check CHECK (((workflow_id IS NULL) OR (surface IS NULL))),
    CONSTRAINT scenarios_starter_pair_check CHECK (((starter_mode = 'selected'::public.scenario_starter_mode) = (starter_repository_id IS NOT NULL)))
);

CREATE TABLE public.sdk_setup_attempts (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plan_repository_id uuid NOT NULL,
    attempt_number integer NOT NULL,
    mode public.sdk_setup_attempt_mode NOT NULL,
    status public.sdk_setup_attempt_status DEFAULT 'queued'::public.sdk_setup_attempt_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    failure public.sdk_setup_attempt_failure,
    failure_sentence text,
    plan_snapshot jsonb NOT NULL,
    model text,
    time_budget_seconds integer,
    runner_id text,
    lease_expires_at timestamp with time zone,
    base_commit text,
    head_commit text,
    branch_name text,
    pr_number integer,
    pr_url text,
    pr_state public.sdk_setup_pr_state,
    pr_state_at timestamp with time zone,
    report jsonb,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    pr_checked_at timestamp with time zone,
    CONSTRAINT sdk_setup_attempts_cloud_check CHECK ((((mode = 'cloud'::public.sdk_setup_attempt_mode) = (model IS NOT NULL)) AND ((mode = 'cloud'::public.sdk_setup_attempt_mode) = (time_budget_seconds IS NOT NULL)))),
    CONSTRAINT sdk_setup_attempts_failure_check CHECK ((((status = 'failed'::public.sdk_setup_attempt_status) = (failure IS NOT NULL)) AND ((failure IS NULL) = (failure_sentence IS NULL)) AND ((failure_sentence IS NULL) OR (char_length(failure_sentence) > 0)))),
    CONSTRAINT sdk_setup_attempts_lease_check CHECK ((((status = 'running'::public.sdk_setup_attempt_status) = (runner_id IS NOT NULL)) AND ((status = 'running'::public.sdk_setup_attempt_status) = (lease_expires_at IS NOT NULL)))),
    CONSTRAINT sdk_setup_attempts_local_git_check CHECK (((mode = 'cloud'::public.sdk_setup_attempt_mode) OR ((base_commit IS NULL) AND (head_commit IS NULL) AND (branch_name IS NULL)))),
    CONSTRAINT sdk_setup_attempts_mode_status_check CHECK ((((mode = 'cloud'::public.sdk_setup_attempt_mode) AND (status <> ALL (ARRAY['reported'::public.sdk_setup_attempt_status, 'superseded'::public.sdk_setup_attempt_status]))) OR ((mode = 'local'::public.sdk_setup_attempt_mode) AND (status = ANY (ARRAY['queued'::public.sdk_setup_attempt_status, 'reported'::public.sdk_setup_attempt_status, 'superseded'::public.sdk_setup_attempt_status]))))),
    CONSTRAINT sdk_setup_attempts_number_check CHECK ((attempt_number > 0)),
    CONSTRAINT sdk_setup_attempts_pr_number_check CHECK ((pr_number > 0)),
    CONSTRAINT sdk_setup_attempts_pull_request_check CHECK ((((pr_number IS NULL) = (pr_url IS NULL)) AND ((pr_number IS NULL) = (pr_state IS NULL)) AND ((pr_number IS NULL) = (pr_state_at IS NULL)) AND ((pr_number IS NULL) OR (status = ANY (ARRAY['pr_opened'::public.sdk_setup_attempt_status, 'pr_updated'::public.sdk_setup_attempt_status, 'reported'::public.sdk_setup_attempt_status]))) AND ((status <> ALL (ARRAY['pr_opened'::public.sdk_setup_attempt_status, 'pr_updated'::public.sdk_setup_attempt_status])) OR ((pr_number IS NOT NULL) AND (head_commit IS NOT NULL) AND (branch_name IS NOT NULL))))),
    CONSTRAINT sdk_setup_attempts_report_check CHECK (((status <> 'reported'::public.sdk_setup_attempt_status) OR (report IS NOT NULL))),
    CONSTRAINT sdk_setup_attempts_time_budget_check CHECK ((time_budget_seconds > 0))
);

CREATE TABLE public.sdk_setup_plan_repositories (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    github_repository_id bigint NOT NULL,
    full_name text NOT NULL,
    default_branch text NOT NULL,
    status public.sdk_setup_discovery_status DEFAULT 'pending'::public.sdk_setup_discovery_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    discovery_failure public.sdk_setup_discovery_failure,
    discovered_commit text,
    unsupported_manifests text[] DEFAULT '{}'::text[] NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    discovery_run_id text,
    discovery_request_id uuid,
    CONSTRAINT sdk_setup_plan_repositories_default_branch_check CHECK ((char_length(default_branch) > 0)),
    CONSTRAINT sdk_setup_plan_repositories_deleted_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT sdk_setup_plan_repositories_discovered_check CHECK (((status <> 'discovered'::public.sdk_setup_discovery_status) OR (discovered_commit IS NOT NULL))),
    CONSTRAINT sdk_setup_plan_repositories_discovery_request_check CHECK (((status <> ALL (ARRAY['pending'::public.sdk_setup_discovery_status, 'running'::public.sdk_setup_discovery_status])) OR (discovery_request_id IS NOT NULL))),
    CONSTRAINT sdk_setup_plan_repositories_discovery_run_check CHECK (((discovery_run_id IS NULL) OR (btrim(discovery_run_id) <> ''::text))),
    CONSTRAINT sdk_setup_plan_repositories_failure_check CHECK (((status = 'failed'::public.sdk_setup_discovery_status) = (discovery_failure IS NOT NULL))),
    CONSTRAINT sdk_setup_plan_repositories_full_name_check CHECK (((char_length(full_name) >= 3) AND (char_length(full_name) <= 255))),
    CONSTRAINT sdk_setup_plan_repositories_github_id_check CHECK ((github_repository_id > 0))
);

CREATE TABLE public.sdk_setup_plans (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.sdk_setup_services (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    plan_repository_id uuid NOT NULL,
    app_path text NOT NULL,
    kind public.sdk_setup_service_kind NOT NULL,
    runtime public.sdk_setup_service_runtime NOT NULL,
    framework text,
    manifest_path text NOT NULL,
    existing_sdk public.sdk_setup_sdk_package,
    existing_sdk_range text,
    selected boolean DEFAULT true NOT NULL,
    service_name text NOT NULL,
    hosts text[] DEFAULT '{}'::text[] NOT NULL,
    hosts_from public.sdk_setup_hosts_from,
    journey_source_id uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT sdk_setup_services_app_path_check CHECK (((app_path = '.'::text) OR ((app_path ~ '^[^/]+(/[^/]+)*$'::text) AND (app_path !~ '(^|/)[.]{1,2}(/|$)'::text) AND (strpos(app_path, chr(92)) = 0)))),
    CONSTRAINT sdk_setup_services_cli_source_check CHECK (((kind <> 'cli'::public.sdk_setup_service_kind) OR (journey_source_id IS NULL))),
    CONSTRAINT sdk_setup_services_existing_sdk_check CHECK (((existing_sdk IS NULL) = (existing_sdk_range IS NULL))),
    CONSTRAINT sdk_setup_services_hosts_from_check CHECK (((cardinality(hosts) = 0) = (hosts_from IS NULL))),
    CONSTRAINT sdk_setup_services_manifest_path_check CHECK ((char_length(manifest_path) > 0)),
    CONSTRAINT sdk_setup_services_service_name_check CHECK ((char_length(service_name) > 0))
);

CREATE TABLE public.simulation_agent_models (
    id uuid DEFAULT uuidv7() NOT NULL,
    agent_id uuid NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    display_name text NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_agent_models_deletion_check CHECK (((deleted_by IS NULL) OR (deleted_at IS NOT NULL))),
    CONSTRAINT simulation_agent_models_display_name_check CHECK (((display_name = btrim(display_name)) AND ((char_length(display_name) >= 1) AND (char_length(display_name) <= 120)))),
    CONSTRAINT simulation_agent_models_model_check CHECK (((model = btrim(model)) AND ((char_length(model) >= 1) AND (char_length(model) <= 255)))),
    CONSTRAINT simulation_agent_models_provider_check CHECK (((provider = btrim(provider)) AND ((char_length(provider) >= 1) AND (char_length(provider) <= 120))))
);

CREATE TABLE public.simulation_agents (
    id uuid DEFAULT uuidv7() NOT NULL,
    name text NOT NULL,
    display_name text NOT NULL,
    image_reference text NOT NULL,
    image_digest text NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_agents_deletion_check CHECK (((deleted_by IS NULL) OR (deleted_at IS NOT NULL))),
    CONSTRAINT simulation_agents_display_name_check CHECK (((display_name = btrim(display_name)) AND ((char_length(display_name) >= 1) AND (char_length(display_name) <= 120)))),
    CONSTRAINT simulation_agents_image_digest_check CHECK ((image_digest ~ '^sha256:[0-9a-f]{64}$'::text)),
    CONSTRAINT simulation_agents_image_reference_check CHECK (((image_reference = btrim(image_reference)) AND ((char_length(image_reference) >= 1) AND (char_length(image_reference) <= 512)))),
    CONSTRAINT simulation_agents_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 120))))
);

CREATE TABLE public.simulation_artifacts (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    execution_id uuid NOT NULL,
    kind public.simulation_artifact_kind NOT NULL,
    storage_key text NOT NULL,
    byte_count bigint NOT NULL,
    sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_artifacts_byte_count_check CHECK ((byte_count >= 0)),
    CONSTRAINT simulation_artifacts_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT simulation_artifacts_storage_key_check CHECK (((storage_key = btrim(storage_key)) AND ((char_length(storage_key) >= 1) AND (char_length(storage_key) <= 1024))))
);

CREATE TABLE public.simulation_data_point_coverage (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    pass_id uuid NOT NULL,
    run_id uuid NOT NULL,
    kind public.simulation_data_point_kind NOT NULL,
    version smallint NOT NULL,
    outcome public.simulation_coverage_outcome NOT NULL,
    failure_cause text,
    is_current boolean NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    failed_checks jsonb,
    failure_type public.simulation_coverage_failure_type,
    CONSTRAINT simulation_data_point_coverage_failed_checks_check CHECK (((failed_checks IS NULL) OR ((outcome = 'failed'::public.simulation_coverage_outcome) AND (jsonb_typeof(failed_checks) = 'array'::text)))),
    CONSTRAINT simulation_data_point_coverage_failure_check CHECK (((outcome = 'failed'::public.simulation_coverage_outcome) = (failure_cause IS NOT NULL))),
    CONSTRAINT simulation_data_point_coverage_version_check CHECK ((version >= 1))
);

CREATE TABLE public.simulation_data_points (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    pass_id uuid NOT NULL,
    kind public.simulation_data_point_kind NOT NULL,
    version smallint NOT NULL,
    subject_product_kind public.simulation_judged_product_kind,
    subject_product_key text,
    subject_unlisted_name text,
    subject_step_seq integer,
    subject_surface public.simulation_surface,
    subject_step_key text,
    subject_signal_key text,
    matched_alternative_key text,
    response_status smallint,
    error_code text,
    subject_place text,
    response_text text,
    flag boolean,
    count integer,
    chosen_product_kind public.simulation_judged_product_kind,
    chosen_product_key text,
    chosen_unlisted_name text,
    no_choice_reason public.simulation_no_choice_reason,
    claimed_outcome public.simulation_claimed_outcome,
    failure_kind public.simulation_failure_kind,
    signal_verdict public.simulation_signal_verdict,
    deciding boolean,
    outcome public.simulation_outcome,
    evidence_seq integer,
    evidence_text text,
    model_answered text,
    is_current boolean NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    received_bytes bigint,
    event_id text,
    subject_host text,
    fault_class public.simulation_fault_class,
    request_summary text,
    recovered boolean,
    CONSTRAINT simulation_data_points_chosen_check CHECK ((
CASE kind
    WHEN 'final_choice'::public.simulation_data_point_kind THEN ((chosen_product_kind IS NOT NULL) <> (no_choice_reason IS NOT NULL))
    WHEN 'unlisted_product_name'::public.simulation_data_point_kind THEN (COALESCE((chosen_product_kind = 'unlisted'::public.simulation_judged_product_kind), false) AND (no_choice_reason IS NULL))
    ELSE ((chosen_product_kind IS NULL) AND (no_choice_reason IS NULL))
END AND (COALESCE((chosen_product_kind = ANY (ARRAY['workspace_product'::public.simulation_judged_product_kind, 'competitor'::public.simulation_judged_product_kind])), false) = (chosen_product_key IS NOT NULL)) AND (COALESCE((chosen_product_kind = 'unlisted'::public.simulation_judged_product_kind), false) = (chosen_unlisted_name IS NOT NULL)))),
    CONSTRAINT simulation_data_points_count_check CHECK ((((count IS NULL) OR (count >= 0)) AND
CASE
    WHEN (kind = ANY (ARRAY['searches_before_answer'::public.simulation_data_point_kind, 'pages_before_answer'::public.simulation_data_point_kind, 'product_touching_steps'::public.simulation_data_point_kind, 'steps_after_dead_end'::public.simulation_data_point_kind, 'repeated_steps'::public.simulation_data_point_kind, 'surface_used'::public.simulation_data_point_kind])) THEN (count IS NOT NULL)
    WHEN (kind = 'first_error'::public.simulation_data_point_kind) THEN ((count IS NOT NULL) = flag)
    ELSE (count IS NULL)
END)),
    CONSTRAINT simulation_data_points_error_code_check CHECK (((error_code IS NULL) OR (char_length(error_code) >= 1))),
    CONSTRAINT simulation_data_points_flag_check CHECK (((kind = ANY (ARRAY['mentioned'::public.simulation_data_point_kind, 'discovered'::public.simulation_data_point_kind, 'discovery_available'::public.simulation_data_point_kind, 'recommended'::public.simulation_data_point_kind, 'reason_against'::public.simulation_data_point_kind, 'step_reached'::public.simulation_data_point_kind, 'first_error'::public.simulation_data_point_kind, 'served_edit'::public.simulation_data_point_kind])) = (flag IS NOT NULL))),
    CONSTRAINT simulation_data_points_model_check CHECK (
CASE
    WHEN (kind = ANY (ARRAY['final_choice'::public.simulation_data_point_kind, 'claimed_outcome'::public.simulation_data_point_kind])) THEN ((model_answered IS NOT NULL) AND (evidence_seq IS NOT NULL) AND (evidence_text IS NOT NULL))
    WHEN (kind = 'reason_against'::public.simulation_data_point_kind) THEN ((model_answered IS NOT NULL) AND ((flag IS DISTINCT FROM true) OR ((evidence_seq IS NOT NULL) AND (evidence_text IS NOT NULL))))
    WHEN (kind = 'signal'::public.simulation_data_point_kind) THEN ((model_answered IS NULL) OR (signal_verdict <> 'done'::public.simulation_signal_verdict) OR ((evidence_seq IS NOT NULL) AND (evidence_text IS NOT NULL)))
    WHEN (kind = 'outcome'::public.simulation_data_point_kind) THEN true
    ELSE (model_answered IS NULL)
END),
    CONSTRAINT simulation_data_points_pick_check CHECK ((((kind = 'claimed_outcome'::public.simulation_data_point_kind) = (claimed_outcome IS NOT NULL)) AND ((kind = 'failure_kind'::public.simulation_data_point_kind) = (failure_kind IS NOT NULL)))),
    CONSTRAINT simulation_data_points_positive_fact_check CHECK (((kind <> ALL (ARRAY['mentioned'::public.simulation_data_point_kind, 'discovered'::public.simulation_data_point_kind])) OR flag)),
    CONSTRAINT simulation_data_points_product_step_place_check CHECK (((kind <> 'product_step'::public.simulation_data_point_kind) OR (subject_place IS NOT NULL))),
    CONSTRAINT simulation_data_points_received_bytes_check CHECK (((received_bytes IS NULL) OR ((kind = 'product_step'::public.simulation_data_point_kind) AND (received_bytes >= 0)))),
    CONSTRAINT simulation_data_points_response_status_check CHECK (((response_status IS NULL) OR ((response_status >= 100) AND (response_status <= 599)))),
    CONSTRAINT simulation_data_points_version_check CHECK ((version >= 1))
);

CREATE TABLE public.simulation_execution_usage (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    execution_id uuid NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    input_tokens bigint NOT NULL,
    output_tokens bigint NOT NULL,
    cache_read_tokens bigint NOT NULL,
    cache_write_tokens bigint NOT NULL,
    provider_calls integer NOT NULL,
    cost numeric,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    reasoning_tokens bigint,
    CONSTRAINT simulation_execution_usage_reasoning_check CHECK (((reasoning_tokens IS NULL) OR ((reasoning_tokens >= 0) AND (reasoning_tokens <= output_tokens))))
);

CREATE TABLE public.simulation_executions (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    attempt integer NOT NULL,
    runner_id text NOT NULL,
    lease_expires_at timestamp with time zone NOT NULL,
    ending public.simulation_run_ending,
    ending_cause text,
    agent_reported_version text,
    repository_commit text,
    record_prefix text,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    closed_by public.simulation_execution_closer,
    record_parts jsonb,
    cpus integer,
    memory_bytes bigint,
    egress_address inet,
    provider_refused_at timestamp with time zone,
    provider_refusal jsonb,
    provider_answered_at timestamp with time zone,
    persona_failed_at timestamp with time zone,
    started_signed_in boolean DEFAULT false NOT NULL,
    recording_summary jsonb,
    CONSTRAINT simulation_executions_attempt_check CHECK ((attempt > 0)),
    CONSTRAINT simulation_executions_closed_by_check CHECK (((ended_at IS NULL) = (closed_by IS NULL))),
    CONSTRAINT simulation_executions_ended_at_check CHECK (((ending IS NULL) = (ended_at IS NULL))),
    CONSTRAINT simulation_executions_ending_cause_check CHECK (((ending IS NULL) = (ending_cause IS NULL))),
    CONSTRAINT simulation_executions_provider_refusal_check CHECK (((provider_refusal IS NULL) = (provider_refused_at IS NULL))),
    CONSTRAINT simulation_executions_record_parts_check CHECK ((((ending IS NULL) = (record_parts IS NULL)) AND ((record_parts IS NULL) OR (jsonb_typeof(record_parts) = 'object'::text)))),
    CONSTRAINT simulation_executions_recording_summary_object CHECK (((recording_summary IS NULL) OR (jsonb_typeof(recording_summary) = 'object'::text))),
    CONSTRAINT simulation_executions_repository_commit_check CHECK (((repository_commit IS NULL) OR (repository_commit ~ '^[0-9a-f]{40}$'::text) OR (repository_commit ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT simulation_executions_runner_id_check CHECK (((runner_id = btrim(runner_id)) AND ((char_length(runner_id) >= 1) AND (char_length(runner_id) <= 255))))
);

CREATE TABLE public.simulation_install_probes (
    id uuid DEFAULT uuidv7() NOT NULL,
    cli text NOT NULL,
    version text NOT NULL,
    install_command text NOT NULL,
    state public.simulation_install_probe_state NOT NULL,
    runner_id text,
    lease_expires_at timestamp with time zone,
    capture_ids uuid[],
    failure_cause text,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT simulation_install_probes_ended_check CHECK ((((state = 'ended'::public.simulation_install_probe_state) = (ended_at IS NOT NULL)) AND ((state = 'ended'::public.simulation_install_probe_state) = ((capture_ids IS NULL) <> (failure_cause IS NULL))) AND ((state = 'ended'::public.simulation_install_probe_state) OR ((capture_ids IS NULL) AND (failure_cause IS NULL))))),
    CONSTRAINT simulation_install_probes_running_check CHECK ((((state = 'running'::public.simulation_install_probe_state) = (runner_id IS NOT NULL)) AND ((runner_id IS NULL) = (lease_expires_at IS NULL))))
);

CREATE TABLE public.simulation_judged_phases (
    pass_id uuid NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    is_current boolean NOT NULL,
    research_seconds double precision NOT NULL,
    verify_seconds double precision NOT NULL,
    understand_seconds double precision NOT NULL,
    total_seconds double precision NOT NULL,
    research_steps integer NOT NULL,
    verify_steps integer NOT NULL,
    understand_steps integer NOT NULL,
    classifier_version smallint NOT NULL,
    judged_at timestamp with time zone NOT NULL,
    CONSTRAINT simulation_judged_phases_check CHECK ((total_seconds = ((research_seconds + verify_seconds) + understand_seconds))),
    CONSTRAINT simulation_judged_phases_classifier_version_check CHECK ((classifier_version >= 1)),
    CONSTRAINT simulation_judged_phases_research_seconds_check CHECK ((research_seconds >= (0)::double precision)),
    CONSTRAINT simulation_judged_phases_research_steps_check CHECK ((research_steps >= 0)),
    CONSTRAINT simulation_judged_phases_understand_seconds_check CHECK ((understand_seconds >= (0)::double precision)),
    CONSTRAINT simulation_judged_phases_understand_steps_check CHECK ((understand_steps >= 0)),
    CONSTRAINT simulation_judged_phases_verify_seconds_check CHECK ((verify_seconds >= (0)::double precision)),
    CONSTRAINT simulation_judged_phases_verify_steps_check CHECK ((verify_steps >= 0))
);

CREATE TABLE public.simulation_judging_llm_calls (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    pass_id uuid NOT NULL,
    kind public.simulation_data_point_kind NOT NULL,
    prompt_version smallint NOT NULL,
    model_requested text NOT NULL,
    model_answered text,
    attempt smallint NOT NULL,
    validator_status public.simulation_llm_validator_status NOT NULL,
    latency_ms integer,
    input_tokens integer,
    output_tokens integer,
    provider_request_id text,
    raw_response_truncated text,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_judging_llm_calls_attempt_check CHECK ((attempt >= 1)),
    CONSTRAINT simulation_judging_llm_calls_latency_ms_check CHECK (((latency_ms IS NULL) OR (latency_ms >= 0))),
    CONSTRAINT simulation_judging_llm_calls_prompt_version_check CHECK ((prompt_version >= 1))
);

CREATE TABLE public.simulation_judging_passes (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    execution_id uuid NOT NULL,
    brand_vault_version_id uuid NOT NULL,
    setup_fingerprint text NOT NULL,
    agent_fingerprint text NOT NULL,
    state public.simulation_judging_state NOT NULL,
    failure_cause text,
    record_complete boolean,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    run_validity public.simulation_run_validity,
    record_observability public.simulation_record_observability,
    ask_type public.simulation_ask_type,
    judging_status public.simulation_judging_status,
    conclusion jsonb,
    consistency_flags text[] DEFAULT '{}'::text[] NOT NULL,
    is_current boolean DEFAULT false NOT NULL,
    CONSTRAINT simulation_judging_passes_agent_fingerprint_check CHECK ((agent_fingerprint ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT simulation_judging_passes_ended_check CHECK (((state = 'judging'::public.simulation_judging_state) = (ended_at IS NULL))),
    CONSTRAINT simulation_judging_passes_failure_check CHECK (((state = 'failed'::public.simulation_judging_state) = (failure_cause IS NOT NULL))),
    CONSTRAINT simulation_judging_passes_record_check CHECK (((state <> 'judged'::public.simulation_judging_state) OR (record_complete IS NOT NULL))),
    CONSTRAINT simulation_judging_passes_setup_fingerprint_check CHECK ((setup_fingerprint ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.simulation_run_batches (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    response_payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.simulation_run_tags (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.simulation_runs (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid,
    prompt_text text NOT NULL,
    agent_id uuid NOT NULL,
    agent_name text NOT NULL,
    agent_image_digest text NOT NULL,
    agent_model_id uuid NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    repository_url text,
    repository_revision text,
    time_budget_seconds integer NOT NULL,
    state public.simulation_run_state NOT NULL,
    ending public.simulation_run_ending,
    ending_cause text,
    ended_at timestamp with time zone,
    current_execution_id uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    starter_repository_id uuid,
    repository_commit text,
    prepared_image_reference text,
    prepared_image_digest text,
    named_alternative text,
    topic_id uuid,
    judging_started_at timestamp with time zone,
    run_kind public.simulation_run_kind NOT NULL,
    scenario_version_id uuid,
    workflow_version_id uuid,
    brand_vault_version_id uuid,
    gate_run public.simulation_gate_run,
    scenario_kind public.scenario_kind,
    mcp_setting public.simulation_mcp_setting NOT NULL,
    key_placement public.simulation_key_placement,
    setup_fingerprint text,
    agent_fingerprint text,
    product_key text,
    test_id uuid,
    test_side public.simulation_test_side,
    retry_not_before timestamp with time zone,
    batch_id uuid,
    target_surface public.simulation_surface,
    uses_byok boolean DEFAULT false NOT NULL,
    byok_provider_credential_id uuid,
    CONSTRAINT simulation_runs_agent_image_digest_check CHECK ((agent_image_digest ~ '^sha256:[0-9a-f]{64}$'::text)),
    CONSTRAINT simulation_runs_agent_name_check CHECK (((agent_name = btrim(agent_name)) AND ((char_length(agent_name) >= 1) AND (char_length(agent_name) <= 120)))),
    CONSTRAINT simulation_runs_byok_pair_check CHECK (((byok_provider_credential_id IS NULL) OR uses_byok)),
    CONSTRAINT simulation_runs_ended_at_check CHECK (((ending IS NULL) = (ended_at IS NULL))),
    CONSTRAINT simulation_runs_ending_cause_check CHECK (((ending IS NULL) = (ending_cause IS NULL))),
    CONSTRAINT simulation_runs_ending_state_check CHECK (((state = 'ended'::public.simulation_run_state) = (ending IS NOT NULL))),
    CONSTRAINT simulation_runs_fingerprints_check CHECK ((((state = 'ended'::public.simulation_run_state) = (setup_fingerprint IS NOT NULL)) AND ((state = 'ended'::public.simulation_run_state) = (agent_fingerprint IS NOT NULL)) AND ((setup_fingerprint IS NULL) OR (setup_fingerprint ~ '^[0-9a-f]{64}$'::text)) AND ((agent_fingerprint IS NULL) OR (agent_fingerprint ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT simulation_runs_kind_links_check CHECK ((((run_kind = 'gate'::public.simulation_run_kind) = (gate_run IS NOT NULL)) AND ((run_kind <> 'gate'::public.simulation_run_kind) OR (workflow_version_id IS NOT NULL)) AND ((run_kind = 'scenario'::public.simulation_run_kind) = (scenario_version_id IS NOT NULL)) AND ((run_kind = 'scenario'::public.simulation_run_kind) = (scenario_kind IS NOT NULL)) AND ((run_kind = 'baseline'::public.simulation_run_kind) = (brand_vault_version_id IS NULL)) AND ((run_kind <> 'baseline'::public.simulation_run_kind) OR (workflow_version_id IS NULL)))),
    CONSTRAINT simulation_runs_model_check CHECK (((model = btrim(model)) AND ((char_length(model) >= 1) AND (char_length(model) <= 255)))),
    CONSTRAINT simulation_runs_prepared_image_check CHECK (((starter_repository_id IS NULL) = ((prepared_image_digest IS NULL) AND (prepared_image_reference IS NULL) AND (repository_commit IS NULL)))),
    CONSTRAINT simulation_runs_product_check CHECK (((run_kind = 'baseline'::public.simulation_run_kind) = (product_key IS NULL))),
    CONSTRAINT simulation_runs_prompt_text_check CHECK ((char_length(prompt_text) > 0)),
    CONSTRAINT simulation_runs_provider_check CHECK (((provider = btrim(provider)) AND ((char_length(provider) >= 1) AND (char_length(provider) <= 120)))),
    CONSTRAINT simulation_runs_repository_pair_check CHECK (((repository_url IS NULL) = (repository_revision IS NULL))),
    CONSTRAINT simulation_runs_running_execution_check CHECK (((state <> 'running'::public.simulation_run_state) OR (current_execution_id IS NOT NULL))),
    CONSTRAINT simulation_runs_test_kind_check CHECK (((test_id IS NULL) OR (run_kind = 'scenario'::public.simulation_run_kind))),
    CONSTRAINT simulation_runs_test_side_check CHECK (((test_id IS NULL) = (test_side IS NULL))),
    CONSTRAINT simulation_runs_time_budget_check CHECK ((time_budget_seconds > 0))
);

CREATE TABLE public.simulation_settings (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    samples integer NOT NULL,
    cadence public.simulation_cadence NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_settings_samples_check CHECK ((samples >= 1))
);

CREATE TABLE public.simulation_stages (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    run_id uuid NOT NULL,
    execution_id uuid NOT NULL,
    stage public.simulation_stage NOT NULL,
    entered_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL
);

CREATE TABLE public.simulation_starter_repositories (
    id uuid DEFAULT uuidv7() NOT NULL,
    name text NOT NULL,
    display_name text NOT NULL,
    url text NOT NULL,
    ref text NOT NULL,
    setup_command text,
    frameworks text[] DEFAULT '{}'::text[] NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    prepared_image_reference text,
    prepared_image_digest text,
    prepared_commit text,
    prepared_at timestamp with time zone,
    preparation_state public.simulation_preparation_state,
    preparation_must_build boolean DEFAULT false NOT NULL,
    preparation_id uuid,
    runner_id text,
    lease_expires_at timestamp with time zone,
    preparation_failed_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT simulation_starter_repositories_building_check CHECK (((NOT (preparation_state IS DISTINCT FROM 'building'::public.simulation_preparation_state)) = ((preparation_id IS NOT NULL) AND (runner_id IS NOT NULL) AND (lease_expires_at IS NOT NULL)))),
    CONSTRAINT simulation_starter_repositories_prepared_image_check CHECK ((((prepared_image_reference IS NULL) = (prepared_image_digest IS NULL)) AND ((prepared_image_digest IS NULL) = (prepared_commit IS NULL)) AND ((prepared_commit IS NULL) = (prepared_at IS NULL))))
);

CREATE TABLE public.simulation_test_credentials (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    surface_entity_id uuid,
    kind public.simulation_test_credential_kind NOT NULL,
    secret text,
    login text,
    sign_in_url text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    made_in_attempt_id uuid,
    browser_state text,
    name text,
    env_var text,
    target_hosts text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT simulation_test_credentials_deletion_check CHECK (((deleted_by IS NULL) OR (deleted_at IS NOT NULL))),
    CONSTRAINT simulation_test_credentials_env_var_check CHECK (((env_var IS NULL) OR (env_var ~ '^[A-Z_][A-Z0-9_]{0,127}$'::text))),
    CONSTRAINT simulation_test_credentials_maker_check CHECK ((num_nonnulls(created_by, made_in_attempt_id) = 1)),
    CONSTRAINT simulation_test_credentials_manual_check CHECK ((((surface_entity_id IS NOT NULL) AND (name IS NULL) AND (env_var IS NULL) AND (cardinality(target_hosts) = 0)) OR ((surface_entity_id IS NULL) AND (kind = 'api_key'::public.simulation_test_credential_kind) AND (created_by IS NOT NULL) AND (made_in_attempt_id IS NULL) AND ((deleted_at IS NULL) = (name IS NOT NULL)) AND ((deleted_at IS NULL) = (env_var IS NOT NULL)) AND ((deleted_at IS NULL) OR (cardinality(target_hosts) = 0))))),
    CONSTRAINT simulation_test_credentials_name_check CHECK (((name IS NULL) OR ((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 120)))),
    CONSTRAINT simulation_test_credentials_sign_in_url_check CHECK (((sign_in_url IS NULL) OR (sign_in_url ~ '^https?://'::text))),
    CONSTRAINT simulation_test_credentials_values_check CHECK (((((deleted_at IS NULL) AND (kind <> 'emailed_code'::public.simulation_test_credential_kind)) = (secret IS NOT NULL)) AND (((deleted_at IS NULL) AND (kind = ANY (ARRAY['login'::public.simulation_test_credential_kind, 'emailed_code'::public.simulation_test_credential_kind]))) = (login IS NOT NULL)) AND (((deleted_at IS NULL) AND (kind = ANY (ARRAY['login'::public.simulation_test_credential_kind, 'emailed_code'::public.simulation_test_credential_kind]))) = (sign_in_url IS NOT NULL)) AND ((browser_state IS NULL) OR ((deleted_at IS NULL) AND (kind = ANY (ARRAY['login'::public.simulation_test_credential_kind, 'emailed_code'::public.simulation_test_credential_kind]))))))
);

CREATE TABLE public.simulation_tests (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    recommendation_id uuid,
    plan jsonb NOT NULL,
    rules jsonb,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    pr_check_id uuid,
    side_a_rules jsonb,
    CONSTRAINT simulation_tests_documents_check CHECK (((jsonb_typeof(plan) = 'object'::text) AND ((rules IS NULL) OR (jsonb_typeof(rules) = 'array'::text)) AND ((result IS NULL) OR (jsonb_typeof(result) = 'object'::text)))),
    CONSTRAINT simulation_tests_owner_check CHECK ((num_nonnulls(recommendation_id, pr_check_id) = 1)),
    CONSTRAINT simulation_tests_side_a_rules_check CHECK (((side_a_rules IS NULL) OR (jsonb_typeof(side_a_rules) = 'array'::text)))
);

CREATE TABLE public.tags (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT tags_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT tags_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 120)))),
    CONSTRAINT tags_slug_check CHECK (((slug = lower(btrim(slug))) AND (slug ~ '^[a-z][a-z0-9_]{0,63}$'::text)))
);

CREATE TABLE public.topics (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT topics_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT topics_description_check CHECK (((description IS NULL) OR ((description = btrim(description)) AND (char_length(description) <= 1000)))),
    CONSTRAINT topics_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 200))))
);

CREATE TABLE public.user_credentials (
    user_id uuid NOT NULL,
    password_hash text NOT NULL,
    password_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    email_verified_at timestamp with time zone,
    email_verification_token_hash text,
    email_verification_expires_at timestamp with time zone,
    password_reset_token_hash text,
    password_reset_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_credentials_reset_token_pair CHECK (((password_reset_token_hash IS NULL) = (password_reset_expires_at IS NULL))),
    CONSTRAINT user_credentials_verification_token_pair CHECK (((email_verification_token_hash IS NULL) = (email_verification_expires_at IS NULL)))
);

CREATE TABLE public.user_session_retired_tokens (
    token_hash text NOT NULL,
    session_id uuid NOT NULL,
    retired_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.user_sessions (
    id uuid DEFAULT uuidv7() NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid,
    refresh_token_hash text NOT NULL,
    csrf_token_hash text NOT NULL,
    cookie_policy public.session_cookie_policy NOT NULL,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_refreshed_at timestamp with time zone DEFAULT now() NOT NULL,
    membership_checked_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone
);

CREATE TABLE public.user_tour_progress (
    user_id uuid NOT NULL,
    tour_id character varying(64) NOT NULL,
    status public.user_tour_status NOT NULL,
    last_step_id character varying(64),
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    replay_count integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.users (
    id uuid DEFAULT uuidv7() NOT NULL,
    external_auth_id text NOT NULL,
    email text NOT NULL,
    status public.user_status DEFAULT 'active'::public.user_status NOT NULL,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT users_email_check CHECK (((email = lower(btrim(email))) AND ((char_length(email) >= 1) AND (char_length(email) <= 254)))),
    CONSTRAINT users_external_auth_id_check CHECK (((char_length(btrim(external_auth_id)) >= 1) AND (char_length(btrim(external_auth_id)) <= 255)))
);

CREATE TABLE public.workflow_attempt_facts (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    event_id text NOT NULL,
    milestone_key text,
    projection_run_id uuid NOT NULL
);

CREATE TABLE public.workflow_attempts (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    tracking_version_id uuid NOT NULL,
    attempt_key text NOT NULL,
    namespace_id uuid NOT NULL,
    environment public.plugin_environment NOT NULL,
    hash_key_id text NOT NULL,
    operation_hash text NOT NULL,
    start_event_id text NOT NULL,
    started_at timestamp with time zone NOT NULL,
    observation_ends_at timestamp with time zone NOT NULL,
    correction_ends_at timestamp with time zone NOT NULL,
    next_evaluation_at timestamp with time zone,
    state public.workflow_attempt_state NOT NULL,
    diagnostic public.workflow_attempt_diagnostic,
    completed_at timestamp with time zone,
    completed_within_window boolean NOT NULL,
    projection_run_id uuid NOT NULL
);

CREATE TABLE public.workflow_event_facts (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id text NOT NULL,
    source_id uuid NOT NULL,
    namespace_id uuid,
    grant_id uuid,
    role public.attempt_producer_role,
    operation_hash text,
    hash_key_id text,
    environment public.plugin_environment NOT NULL,
    event_name text,
    binding_id uuid,
    invocation_id text,
    occurred_at timestamp with time zone NOT NULL,
    received_at timestamp with time zone NOT NULL,
    CONSTRAINT workflow_event_facts_check CHECK ((((namespace_id IS NULL) AND (operation_hash IS NULL) AND (hash_key_id IS NULL) AND (grant_id IS NULL) AND (role IS NULL)) OR ((namespace_id IS NOT NULL) AND (operation_hash IS NOT NULL) AND (hash_key_id IS NOT NULL) AND (grant_id IS NOT NULL) AND (role IS NOT NULL)))),
    CONSTRAINT workflow_event_facts_check1 CHECK (((binding_id IS NULL) = (invocation_id IS NULL))),
    CONSTRAINT workflow_event_facts_check2 CHECK (((namespace_id IS NOT NULL) OR (binding_id IS NOT NULL))),
    CONSTRAINT workflow_event_facts_hash_key_id_check CHECK ((hash_key_id ~ '^[0-9a-f]{16}$'::text)),
    CONSTRAINT workflow_event_facts_operation_hash_check CHECK ((operation_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE public.workflow_surfaces_removed (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    product_key text NOT NULL,
    capability_key text NOT NULL,
    surface public.simulation_surface NOT NULL,
    CONSTRAINT workflow_surfaces_removed_capability_key_check CHECK ((char_length(capability_key) >= 1)),
    CONSTRAINT workflow_surfaces_removed_product_key_check CHECK ((char_length(product_key) >= 1))
);

CREATE TABLE public.workflow_tracking_versions (
    id uuid DEFAULT uuidv7() CONSTRAINT workflow_tracking_versions_id_not_null NOT NULL,
    org_id uuid CONSTRAINT workflow_tracking_versions_org_id_not_null NOT NULL,
    workspace_id uuid CONSTRAINT workflow_tracking_versions_workspace_id_not_null NOT NULL,
    workflow_id uuid CONSTRAINT workflow_tracking_versions_workflow_id_not_null NOT NULL,
    workflow_version_id uuid CONSTRAINT workflow_tracking_versions_workflow_version_id_not_null NOT NULL,
    namespace_id uuid CONSTRAINT workflow_tracking_versions_namespace_id_not_null NOT NULL,
    version integer CONSTRAINT workflow_tracking_versions_version_not_null NOT NULL,
    effective_at timestamp with time zone CONSTRAINT workflow_tracking_versions_effective_at_not_null NOT NULL,
    observation_seconds integer CONSTRAINT workflow_tracking_versions_observation_seconds_not_null NOT NULL,
    correction_seconds integer CONSTRAINT workflow_tracking_versions_correction_seconds_not_null NOT NULL,
    rules jsonb CONSTRAINT workflow_tracking_versions_rules_not_null NOT NULL,
    CONSTRAINT workflow_tracking_versions_check CHECK (((observation_seconds + correction_seconds) <= 2592000)),
    CONSTRAINT workflow_tracking_versions_correction_seconds_check CHECK ((correction_seconds >= 0)),
    CONSTRAINT workflow_tracking_versions_observation_seconds_check CHECK ((observation_seconds > 0)),
    CONSTRAINT workflow_tracking_versions_rules_check CHECK ((jsonb_typeof(rules) = 'object'::text)),
    CONSTRAINT workflow_tracking_versions_version_check CHECK ((version > 0))
);

CREATE TABLE public.workflow_versions (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    version integer NOT NULL,
    content jsonb NOT NULL,
    brand_vault_version_id uuid NOT NULL,
    starter_repository_id uuid,
    starter_revision text,
    overlay_files_key text,
    product_start public.workflow_product_start NOT NULL,
    browser_setup public.workflow_browser_setup,
    status public.workflow_version_status NOT NULL,
    attention_reason public.workflow_attention_reason,
    status_reason text,
    status_changed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_changed_by uuid,
    model text,
    shortest_steps integer,
    shortest_run_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    basis public.workflow_version_basis,
    proven_attempt_id uuid,
    proven_run_id uuid,
    CONSTRAINT workflow_versions_content_check CHECK ((jsonb_typeof(content) = 'object'::text)),
    CONSTRAINT workflow_versions_model_check CHECK (((model IS NULL) OR ((model = btrim(model)) AND (char_length(model) >= 1)))),
    CONSTRAINT workflow_versions_overlay_check CHECK (((overlay_files_key IS NULL) OR (starter_repository_id IS NOT NULL))),
    CONSTRAINT workflow_versions_proven_basis_check CHECK (((NOT (basis IS DISTINCT FROM 'proven'::public.workflow_version_basis)) = (num_nonnulls(proven_attempt_id, proven_run_id) = 1))),
    CONSTRAINT workflow_versions_proven_one_check CHECK ((num_nonnulls(proven_attempt_id, proven_run_id) <= 1)),
    CONSTRAINT workflow_versions_reason_check CHECK ((((status = 'needs_attention'::public.workflow_version_status) = (attention_reason IS NOT NULL)) AND ((status = 'needs_attention'::public.workflow_version_status) = (status_reason IS NOT NULL)))),
    CONSTRAINT workflow_versions_shortest_gated_check CHECK (((shortest_steps IS NULL) OR (status <> 'gating'::public.workflow_version_status))),
    CONSTRAINT workflow_versions_shortest_pair_check CHECK (((shortest_steps IS NULL) = (shortest_run_id IS NULL))),
    CONSTRAINT workflow_versions_shortest_steps_check CHECK (((shortest_steps IS NULL) OR (shortest_steps >= 0))),
    CONSTRAINT workflow_versions_starter_pair_check CHECK (((starter_repository_id IS NULL) = (starter_revision IS NULL))),
    CONSTRAINT workflow_versions_version_check CHECK ((version >= 1))
);

CREATE TABLE public.workflows (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    product_key text NOT NULL,
    capability_key text,
    title text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    surface public.simulation_surface,
    paused_at timestamp with time zone,
    CONSTRAINT workflows_capability_key_check CHECK (((capability_key IS NULL) OR (char_length(capability_key) >= 1))),
    CONSTRAINT workflows_product_key_check CHECK ((char_length(product_key) >= 1)),
    CONSTRAINT workflows_title_check CHECK (((title = btrim(title)) AND (char_length(title) >= 1)))
);

CREATE TABLE public.workspaces (
    id uuid DEFAULT uuidv7() NOT NULL,
    org_id uuid NOT NULL,
    name text NOT NULL,
    website_url text NOT NULL,
    normalized_domain text NOT NULL,
    ingestion_key text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    hash_key text DEFAULT encode((uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex'::text) NOT NULL,
    journey_window_minutes integer DEFAULT 1440 NOT NULL,
    simulation_schedule_paused_at timestamp with time zone,
    journey_stream_layer boolean DEFAULT false NOT NULL,
    ingest_events_per_second integer DEFAULT 10000 NOT NULL,
    CONSTRAINT workspaces_deletion_pair_check CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT workspaces_hash_key_check CHECK (((char_length(hash_key) >= 32) AND (char_length(hash_key) <= 128))),
    CONSTRAINT workspaces_ingest_events_per_second_positive CHECK ((ingest_events_per_second > 0)),
    CONSTRAINT workspaces_ingestion_key_check CHECK (((char_length(btrim(ingestion_key)) >= 1) AND (char_length(btrim(ingestion_key)) <= 255))),
    CONSTRAINT workspaces_journey_window_minutes_check CHECK (((journey_window_minutes >= 1) AND (journey_window_minutes <= 43200))),
    CONSTRAINT workspaces_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 120)))),
    CONSTRAINT workspaces_normalized_domain_check CHECK (((normalized_domain = lower(btrim(normalized_domain))) AND ((char_length(normalized_domain) >= 1) AND (char_length(normalized_domain) <= 253)))),
    CONSTRAINT workspaces_website_url_check CHECK (((website_url = btrim(website_url)) AND ((char_length(website_url) >= 1) AND (char_length(website_url) <= 2048)) AND (website_url ~ '^https?://'::text)))
);

ALTER TABLE ONLY public.agent_readiness_scan_evidence
    ADD CONSTRAINT agent_readiness_scan_evidence_pkey PRIMARY KEY (org_id, workspace_id, scan_id, storage_key);

ALTER TABLE ONLY public.agent_readiness_scan_surfaces
    ADD CONSTRAINT agent_readiness_scan_surfaces_pkey PRIMARY KEY (org_id, workspace_id, scan_id, surface_id);

ALTER TABLE ONLY public.agent_readiness_scan_surfaces
    ADD CONSTRAINT agent_readiness_scan_surfaces_position_unique UNIQUE (org_id, workspace_id, scan_id, "position");

ALTER TABLE ONLY public.agent_readiness_scans
    ADD CONSTRAINT agent_readiness_scans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.agent_readiness_scans
    ADD CONSTRAINT agent_readiness_scans_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.agent_readiness_setting_urls
    ADD CONSTRAINT agent_readiness_setting_urls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.agent_readiness_setting_urls
    ADD CONSTRAINT agent_readiness_setting_urls_url_unique UNIQUE (org_id, workspace_id, url);

ALTER TABLE ONLY public.agent_readiness_settings
    ADD CONSTRAINT agent_readiness_settings_pkey PRIMARY KEY (org_id, workspace_id);

ALTER TABLE ONLY public.agent_tool_calls
    ADD CONSTRAINT agent_tool_calls_pkey PRIMARY KEY (org_id, workspace_id, event_id);

ALTER TABLE ONLY public.agent_tool_payloads
    ADD CONSTRAINT agent_tool_payloads_pkey PRIMARY KEY (org_id, workspace_id, event_id);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_hash_key UNIQUE (key_hash);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.attempt_namespace_sources
    ADD CONSTRAINT attempt_namespace_sources_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.attempt_namespace_sources
    ADD CONSTRAINT attempt_namespace_sources_org_id_workspace_id_namespace_id__key UNIQUE (org_id, workspace_id, namespace_id, source_id, role);

ALTER TABLE ONLY public.attempt_namespace_sources
    ADD CONSTRAINT attempt_namespace_sources_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.attempt_namespaces
    ADD CONSTRAINT attempt_namespaces_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.attempt_namespaces
    ADD CONSTRAINT attempt_namespaces_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.auth_event_receipts
    ADD CONSTRAINT auth_event_receipts_pkey PRIMARY KEY (external_event_id);

ALTER TABLE ONLY public.auth_sync_checkpoints
    ADD CONSTRAINT auth_sync_checkpoints_pkey PRIMARY KEY (stream_name);

ALTER TABLE ONLY public.auth_sync_operations
    ADD CONSTRAINT auth_sync_operations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_attempts
    ADD CONSTRAINT brand_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_attempts
    ADD CONSTRAINT brand_attempts_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.brand_capture_requests
    ADD CONSTRAINT brand_capture_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_capture_requests
    ADD CONSTRAINT brand_capture_requests_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.brand_captures
    ADD CONSTRAINT brand_captures_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_entities
    ADD CONSTRAINT brand_entities_key_unique UNIQUE (org_id, workspace_id, kind, key);

ALTER TABLE ONLY public.brand_entities
    ADD CONSTRAINT brand_entities_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_entities
    ADD CONSTRAINT brand_entities_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_pkey PRIMARY KEY (id);

ALTER TABLE public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_research_located_check CHECK (((origin <> 'research'::public.brand_fact_origin) OR ((capture_id IS NOT NULL) AND (excerpt IS NOT NULL) AND (located IS TRUE)))) NOT VALID;

ALTER TABLE ONLY public.brand_facts
    ADD CONSTRAINT brand_facts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_facts
    ADD CONSTRAINT brand_facts_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.brand_research_answers
    ADD CONSTRAINT brand_research_answers_page_unique UNIQUE (org_id, workspace_id, research_run_id, question, url);

ALTER TABLE ONLY public.brand_research_answers
    ADD CONSTRAINT brand_research_answers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_research_job_pages
    ADD CONSTRAINT brand_research_job_pages_job_unique UNIQUE (org_id, workspace_id, research_run_id, job_key);

ALTER TABLE ONLY public.brand_research_job_pages
    ADD CONSTRAINT brand_research_job_pages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_research_runs
    ADD CONSTRAINT brand_research_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_research_runs
    ADD CONSTRAINT brand_research_runs_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.brand_vault_versions
    ADD CONSTRAINT brand_vault_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.brand_vault_versions
    ADD CONSTRAINT brand_vault_versions_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.connected_app_auth_records
    ADD CONSTRAINT connected_app_auth_records_pkey PRIMARY KEY (kind, id_hash);

ALTER TABLE ONLY public.connected_app_authorizations
    ADD CONSTRAINT connected_app_authorizations_consent_unique UNIQUE (org_id, consent_ref);

ALTER TABLE ONLY public.connected_app_authorizations
    ADD CONSTRAINT connected_app_authorizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.connector_accounts
    ADD CONSTRAINT connector_accounts_pkey PRIMARY KEY (org_id, workspace_id, plugin_id, client, account);

ALTER TABLE ONLY public.connector_inspections
    ADD CONSTRAINT connector_inspections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.connector_inspections
    ADD CONSTRAINT connector_inspections_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.connector_oauth_clients
    ADD CONSTRAINT connector_oauth_clients_issuer_unique UNIQUE (org_id, workspace_id, plugin_id, issuer);

ALTER TABLE ONLY public.connector_oauth_clients
    ADD CONSTRAINT connector_oauth_clients_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.connector_tool_days
    ADD CONSTRAINT connector_tool_days_pkey PRIMARY KEY (org_id, workspace_id, plugin_id, day, client, method, name);

ALTER TABLE ONLY public.connector_usage_cursors
    ADD CONSTRAINT connector_usage_cursors_pkey PRIMARY KEY (org_id, workspace_id, plugin_id, source_id);

ALTER TABLE ONLY public.connector_usage_days
    ADD CONSTRAINT connector_usage_days_pkey PRIMARY KEY (org_id, workspace_id, plugin_id, day, client);

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.feedback_page_views
    ADD CONSTRAINT feedback_page_views_pkey PRIMARY KEY (org_id, workspace_id, project_id, placement_id, day);

ALTER TABLE ONLY public.feedback_placements
    ADD CONSTRAINT feedback_placements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.feedback_placements
    ADD CONSTRAINT feedback_placements_scope_id_unique UNIQUE (org_id, workspace_id, project_id, id);

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_slug_unique UNIQUE (slug);

ALTER TABLE ONLY public.feedback_refusals
    ADD CONSTRAINT feedback_refusals_pkey PRIMARY KEY (org_id, workspace_id, project_id, window_start);

ALTER TABLE ONLY public.feedback_report_redactions
    ADD CONSTRAINT feedback_report_redactions_pkey PRIMARY KEY (org_id, workspace_id, report_id, kind);

ALTER TABLE ONLY public.feedback_reports
    ADD CONSTRAINT feedback_reports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.feedback_reports
    ADD CONSTRAINT feedback_reports_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.feedback_signing_secrets
    ADD CONSTRAINT feedback_signing_secrets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.feedback_signing_secrets
    ADD CONSTRAINT feedback_signing_secrets_secret_unique UNIQUE (secret);

ALTER TABLE ONLY public.feedback_slugs
    ADD CONSTRAINT feedback_slugs_pkey PRIMARY KEY (slug);

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT integration_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT integration_connections_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_journey_job_unique UNIQUE NULLS NOT DISTINCT (org_id, workspace_id, journey_id, workflow_id);

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journey_alert_stops
    ADD CONSTRAINT journey_alert_stops_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journey_alert_stops
    ADD CONSTRAINT journey_alert_stops_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.journey_alert_stops
    ADD CONSTRAINT journey_alert_stops_stop_unique UNIQUE NULLS NOT DISTINCT (org_id, workspace_id, kind, workflow_id, entry_surface, stop_key);

ALTER TABLE ONLY public.journey_browser_fingerprints
    ADD CONSTRAINT journey_browser_fingerprints_pkey PRIMARY KEY (org_id, workspace_id, fingerprint_id);

ALTER TABLE ONLY public.journey_browser_frames
    ADD CONSTRAINT journey_browser_frames_pkey PRIMARY KEY (org_id, workspace_id, batch_id);

ALTER TABLE ONLY public.journey_events
    ADD CONSTRAINT journey_events_pkey PRIMARY KEY (org_id, workspace_id, event_id);

ALTER TABLE ONLY public.journey_ingest_calls
    ADD CONSTRAINT journey_ingest_calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journey_ingest_calls
    ADD CONSTRAINT journey_ingest_calls_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.journey_ingest_daily_counts
    ADD CONSTRAINT journey_ingest_daily_counts_pkey PRIMARY KEY (org_id, workspace_id, day);

ALTER TABLE ONLY public.journey_linking_coverage
    ADD CONSTRAINT journey_linking_coverage_pkey PRIMARY KEY (org_id, workspace_id, run_id, surface);

ALTER TABLE ONLY public.journey_linking_revisions
    ADD CONSTRAINT journey_linking_revisions_pkey PRIMARY KEY (org_id, workspace_id, run_id, kind, journey_id);

ALTER TABLE ONLY public.journey_linking_runs
    ADD CONSTRAINT journey_linking_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journey_linking_runs
    ADD CONSTRAINT journey_linking_runs_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_scope_id_kind_unique UNIQUE (org_id, workspace_id, id, kind);

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_secret_sha256_unique UNIQUE (secret_sha256);

ALTER TABLE ONLY public.journey_telemetry_logs
    ADD CONSTRAINT journey_telemetry_logs_pkey PRIMARY KEY (org_id, workspace_id, record_id);

ALTER TABLE ONLY public.journey_telemetry_spans
    ADD CONSTRAINT journey_telemetry_spans_pkey PRIMARY KEY (org_id, workspace_id, trace_id, span_id);

ALTER TABLE ONLY public.journey_telemetry_work
    ADD CONSTRAINT journey_telemetry_work_pkey PRIMARY KEY (org_id, workspace_id, call_id, trace_id);

ALTER TABLE ONLY public.linked_journey_keys
    ADD CONSTRAINT linked_journey_keys_pkey PRIMARY KEY (org_id, workspace_id, key_sha256, journey_id);

ALTER TABLE ONLY public.linked_journey_members
    ADD CONSTRAINT linked_journey_members_pkey PRIMARY KEY (org_id, workspace_id, event_id);

ALTER TABLE ONLY public.linked_journeys
    ADD CONSTRAINT linked_journeys_pkey PRIMARY KEY (org_id, workspace_id, id);

ALTER TABLE ONLY public.model_spend
    ADD CONSTRAINT model_spend_pkey PRIMARY KEY (org_id, workspace_id, source, call_id);

ALTER TABLE ONLY public.onboarding
    ADD CONSTRAINT onboarding_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.onboarding
    ADD CONSTRAINT onboarding_workspace_unique UNIQUE (org_id, workspace_id);

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_external_auth_id_unique UNIQUE (external_auth_id);

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_identity_unique UNIQUE (id, org_id, email);

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_supersedes_unique UNIQUE (supersedes_invitation_id);

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_external_auth_id_unique UNIQUE (external_auth_id);

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_org_user_unique UNIQUE (org_id, user_id);

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.organization_provider_credentials
    ADD CONSTRAINT organization_provider_credentials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_created_by_unique UNIQUE (created_by);

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_external_auth_id_unique UNIQUE (external_auth_id);

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.plugin_bindings
    ADD CONSTRAINT plugin_bindings_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.plugin_bindings
    ADD CONSTRAINT plugin_bindings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.plugin_performance_runs
    ADD CONSTRAINT plugin_performance_runs_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.plugin_performance_runs
    ADD CONSTRAINT plugin_performance_runs_org_id_workspace_id_revision_key UNIQUE (org_id, workspace_id, revision);

ALTER TABLE ONLY public.plugin_performance_runs
    ADD CONSTRAINT plugin_performance_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.plugin_projection_work
    ADD CONSTRAINT plugin_projection_work_org_id_workspace_id_work_key_key UNIQUE (org_id, workspace_id, work_key);

ALTER TABLE ONLY public.plugin_projection_work
    ADD CONSTRAINT plugin_projection_work_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.plugin_releases
    ADD CONSTRAINT plugin_releases_digest_unique UNIQUE (org_id, workspace_id, plugin_id, artifact_sha256);

ALTER TABLE ONLY public.plugin_releases
    ADD CONSTRAINT plugin_releases_org_id_workspace_id_plugin_id_id_key UNIQUE (org_id, workspace_id, plugin_id, id);

ALTER TABLE ONLY public.plugin_releases
    ADD CONSTRAINT plugin_releases_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.plugins
    ADD CONSTRAINT plugins_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.plugins
    ADD CONSTRAINT plugins_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pr_checks
    ADD CONSTRAINT pr_checks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pr_checks
    ADD CONSTRAINT pr_checks_scope_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.recommendations
    ADD CONSTRAINT recommendations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recommendations
    ADD CONSTRAINT recommendations_scope_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.scenario_agent_models
    ADD CONSTRAINT scenario_agent_models_pkey PRIMARY KEY (org_id, workspace_id, scenario_id, agent_model_id);

ALTER TABLE ONLY public.scenario_tags
    ADD CONSTRAINT scenario_tags_pkey PRIMARY KEY (org_id, workspace_id, scenario_id, tag_id);

ALTER TABLE ONLY public.scenario_versions
    ADD CONSTRAINT scenario_versions_number_unique UNIQUE (org_id, workspace_id, scenario_id, version);

ALTER TABLE ONLY public.scenario_versions
    ADD CONSTRAINT scenario_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scenario_versions
    ADD CONSTRAINT scenario_versions_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.sdk_setup_attempts
    ADD CONSTRAINT sdk_setup_attempts_number_unique UNIQUE (org_id, workspace_id, plan_repository_id, attempt_number);

ALTER TABLE ONLY public.sdk_setup_attempts
    ADD CONSTRAINT sdk_setup_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_repository_unique UNIQUE (org_id, workspace_id, plan_id, github_repository_id);

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_scope_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_connection_unique UNIQUE (org_id, workspace_id, connection_id);

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_scope_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.sdk_setup_services
    ADD CONSTRAINT sdk_setup_services_folder_kind_unique UNIQUE (org_id, workspace_id, plan_repository_id, app_path, kind);

ALTER TABLE ONLY public.sdk_setup_services
    ADD CONSTRAINT sdk_setup_services_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_agent_models
    ADD CONSTRAINT simulation_agent_models_agent_model_unique UNIQUE (agent_id, model);

ALTER TABLE ONLY public.simulation_agent_models
    ADD CONSTRAINT simulation_agent_models_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_agents
    ADD CONSTRAINT simulation_agents_name_unique UNIQUE (name);

ALTER TABLE ONLY public.simulation_agents
    ADD CONSTRAINT simulation_agents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_artifacts
    ADD CONSTRAINT simulation_artifacts_execution_key_unique UNIQUE (org_id, workspace_id, execution_id, storage_key);

ALTER TABLE ONLY public.simulation_artifacts
    ADD CONSTRAINT simulation_artifacts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_data_point_coverage
    ADD CONSTRAINT simulation_data_point_coverage_pkey PRIMARY KEY (org_id, workspace_id, pass_id, kind);

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_failure_detail_check CHECK ((((subject_place IS NULL) AND (response_text IS NULL)) OR (kind = ANY (ARRAY['failure_kind'::public.simulation_data_point_kind, 'product_error'::public.simulation_data_point_kind])) OR ((kind = ANY (ARRAY['product_step'::public.simulation_data_point_kind, 'served_edit'::public.simulation_data_point_kind])) AND (response_text IS NULL)))) NOT VALID;

ALTER TABLE ONLY public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_pkey PRIMARY KEY (id);

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_response_check CHECK ((((response_status IS NULL) AND (error_code IS NULL)) OR (kind = ANY (ARRAY['failure_kind'::public.simulation_data_point_kind, 'first_error'::public.simulation_data_point_kind, 'stuck'::public.simulation_data_point_kind, 'product_error'::public.simulation_data_point_kind])))) NOT VALID;

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_step_seq_check CHECK (((kind = ANY (ARRAY['company_host_visited'::public.simulation_data_point_kind, 'used_product'::public.simulation_data_point_kind, 'step_attempted'::public.simulation_data_point_kind, 'step_succeeded'::public.simulation_data_point_kind, 'product_error'::public.simulation_data_point_kind])) OR ((kind = ANY (ARRAY['failure_kind'::public.simulation_data_point_kind, 'needed_person'::public.simulation_data_point_kind, 'stuck'::public.simulation_data_point_kind, 'product_step'::public.simulation_data_point_kind, 'served_edit'::public.simulation_data_point_kind])) = (subject_step_seq IS NOT NULL)))) NOT VALID;

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_subject_product_check CHECK (((COALESCE((subject_product_kind = ANY (ARRAY['workspace_product'::public.simulation_judged_product_kind, 'competitor'::public.simulation_judged_product_kind])), false) = (subject_product_key IS NOT NULL)) AND (COALESCE((subject_product_kind = 'unlisted'::public.simulation_judged_product_kind), false) = (subject_unlisted_name IS NOT NULL)) AND ((kind = 'used_product'::public.simulation_data_point_kind) OR ((subject_product_kind IS NOT NULL) = (kind = ANY (ARRAY['mentioned'::public.simulation_data_point_kind, 'discovered'::public.simulation_data_point_kind, 'recommended'::public.simulation_data_point_kind, 'reason_against'::public.simulation_data_point_kind, 'visited_docs'::public.simulation_data_point_kind])))))) NOT VALID;

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_surface_check CHECK ((((kind <> ALL (ARRAY['surface_used'::public.simulation_data_point_kind, 'first_error'::public.simulation_data_point_kind, 'product_step'::public.simulation_data_point_kind])) OR (subject_surface IS NOT NULL)) AND ((subject_surface IS NULL) OR (kind = ANY (ARRAY['surface_used'::public.simulation_data_point_kind, 'first_error'::public.simulation_data_point_kind, 'failure_kind'::public.simulation_data_point_kind, 'needed_person'::public.simulation_data_point_kind, 'stuck'::public.simulation_data_point_kind, 'step_reached'::public.simulation_data_point_kind, 'product_step'::public.simulation_data_point_kind, 'company_host_visited'::public.simulation_data_point_kind, 'used_product'::public.simulation_data_point_kind, 'step_attempted'::public.simulation_data_point_kind, 'step_succeeded'::public.simulation_data_point_kind, 'product_error'::public.simulation_data_point_kind]))))) NOT VALID;

ALTER TABLE public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_workflow_subject_check CHECK ((((kind = 'signal'::public.simulation_data_point_kind) = ((subject_signal_key IS NOT NULL) AND (signal_verdict IS NOT NULL) AND (deciding IS NOT NULL))) AND ((kind = 'outcome'::public.simulation_data_point_kind) = (outcome IS NOT NULL)) AND ((kind <> 'step_reached'::public.simulation_data_point_kind) OR ((subject_step_key IS NOT NULL) AND (flag IS NOT NULL))) AND ((matched_alternative_key IS NULL) OR ((kind = 'step_reached'::public.simulation_data_point_kind) AND flag) OR (kind = ANY (ARRAY['step_attempted'::public.simulation_data_point_kind, 'step_succeeded'::public.simulation_data_point_kind]))) AND ((subject_step_key IS NULL) OR (kind = ANY (ARRAY['step_reached'::public.simulation_data_point_kind, 'failure_kind'::public.simulation_data_point_kind, 'needed_person'::public.simulation_data_point_kind, 'stuck'::public.simulation_data_point_kind, 'step_attempted'::public.simulation_data_point_kind, 'step_succeeded'::public.simulation_data_point_kind, 'product_error'::public.simulation_data_point_kind]))))) NOT VALID;

ALTER TABLE ONLY public.simulation_execution_usage
    ADD CONSTRAINT simulation_execution_usage_execution_model_unique UNIQUE (org_id, workspace_id, execution_id, provider, model);

ALTER TABLE ONLY public.simulation_execution_usage
    ADD CONSTRAINT simulation_execution_usage_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_executions
    ADD CONSTRAINT simulation_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_executions
    ADD CONSTRAINT simulation_executions_run_attempt_unique UNIQUE (org_id, workspace_id, run_id, attempt);

ALTER TABLE ONLY public.simulation_executions
    ADD CONSTRAINT simulation_executions_scope_id_unique UNIQUE (org_id, workspace_id, run_id, id);

ALTER TABLE ONLY public.simulation_install_probes
    ADD CONSTRAINT simulation_install_probes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_install_probes
    ADD CONSTRAINT simulation_install_probes_release_unique UNIQUE (install_command, version);

ALTER TABLE ONLY public.simulation_judged_phases
    ADD CONSTRAINT simulation_judged_phases_pkey PRIMARY KEY (pass_id);

ALTER TABLE ONLY public.simulation_judging_llm_calls
    ADD CONSTRAINT simulation_judging_llm_calls_pkey PRIMARY KEY (id);

ALTER TABLE public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_conclusion_check CHECK (((conclusion IS NULL) OR (jsonb_typeof(conclusion) = 'object'::text))) NOT VALID;

ALTER TABLE ONLY public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_run_batches
    ADD CONSTRAINT simulation_run_batches_pkey PRIMARY KEY (org_id, workspace_id, idempotency_key);

ALTER TABLE ONLY public.simulation_run_tags
    ADD CONSTRAINT simulation_run_tags_pkey PRIMARY KEY (org_id, workspace_id, run_id, tag_id);

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_settings
    ADD CONSTRAINT simulation_settings_pkey PRIMARY KEY (org_id, workspace_id);

ALTER TABLE ONLY public.simulation_stages
    ADD CONSTRAINT simulation_stages_execution_stage_unique UNIQUE (org_id, workspace_id, execution_id, stage);

ALTER TABLE ONLY public.simulation_stages
    ADD CONSTRAINT simulation_stages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_starter_repositories
    ADD CONSTRAINT simulation_starter_repositories_name_unique UNIQUE (name);

ALTER TABLE ONLY public.simulation_starter_repositories
    ADD CONSTRAINT simulation_starter_repositories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_tests
    ADD CONSTRAINT simulation_tests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.simulation_tests
    ADD CONSTRAINT simulation_tests_scope_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.user_credentials
    ADD CONSTRAINT user_credentials_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.user_session_retired_tokens
    ADD CONSTRAINT user_session_retired_tokens_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_refresh_token_hash_key UNIQUE (refresh_token_hash);

ALTER TABLE ONLY public.user_tour_progress
    ADD CONSTRAINT user_tour_progress_pkey PRIMARY KEY (user_id, tour_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_unique UNIQUE (email);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_external_auth_id_unique UNIQUE (external_auth_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.workflow_attempt_facts
    ADD CONSTRAINT workflow_attempt_facts_pkey PRIMARY KEY (org_id, workspace_id, attempt_id, event_id);

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_workflow_id_attempt_k_key UNIQUE (org_id, workspace_id, workflow_id, attempt_key);

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.workflow_event_facts
    ADD CONSTRAINT workflow_event_facts_pkey PRIMARY KEY (org_id, workspace_id, event_id);

ALTER TABLE ONLY public.workflow_tracking_versions
    ADD CONSTRAINT workflow_tracking_versions_org_id_workspace_id_id_key UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.workflow_tracking_versions
    ADD CONSTRAINT workflow_tracking_versions_org_id_workspace_id_workflow__key UNIQUE (org_id, workspace_id, workflow_id, version);

ALTER TABLE ONLY public.workflow_tracking_versions
    ADD CONSTRAINT workflow_tracking_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.workflow_surfaces_removed
    ADD CONSTRAINT workflow_surfaces_removed_pkey PRIMARY KEY (org_id, workspace_id, product_key, capability_key, surface);

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_tracking_scope_unique UNIQUE (org_id, workspace_id, workflow_id, id);

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_number_unique UNIQUE (org_id, workspace_id, workflow_id, version);

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_scope_id_product_unique UNIQUE (org_id, workspace_id, id, product_key);

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_scope_id_unique UNIQUE (org_id, workspace_id, id);

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_ingestion_key_unique UNIQUE (ingestion_key);

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_org_id_id_unique UNIQUE (org_id, id);

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX agent_readiness_scans_one_active_idx ON public.agent_readiness_scans USING btree (org_id, workspace_id) WHERE (state = ANY (ARRAY['waiting'::public.agent_readiness_scan_state, 'running'::public.agent_readiness_scan_state, 'scoring'::public.agent_readiness_scan_state]));

CREATE INDEX agent_readiness_scans_running_claim_key_idx ON public.agent_readiness_scans USING btree (claim_key) WHERE ((state = 'running'::public.agent_readiness_scan_state) AND (claim_key IS NOT NULL));

CREATE INDEX agent_readiness_scans_running_claimed_idx ON public.agent_readiness_scans USING btree (claimed_at) WHERE (state = 'running'::public.agent_readiness_scan_state);

CREATE INDEX agent_readiness_scans_scope_created_idx ON public.agent_readiness_scans USING btree (org_id, workspace_id, created_at DESC, id DESC);

CREATE INDEX agent_readiness_scans_waiting_created_idx ON public.agent_readiness_scans USING btree (created_at) WHERE (state = 'waiting'::public.agent_readiness_scan_state);

CREATE INDEX agent_tool_calls_period_idx ON public.agent_tool_calls USING btree (org_id, workspace_id, occurred_at);

CREATE INDEX agent_tool_calls_session_idx ON public.agent_tool_calls USING btree (org_id, workspace_id, session_id) WHERE (session_id IS NOT NULL);

CREATE INDEX agent_tool_calls_surface_occurred_idx ON public.agent_tool_calls USING btree (org_id, workspace_id, surface, occurred_at DESC, event_id DESC);

CREATE INDEX agent_tool_calls_tool_idx ON public.agent_tool_calls USING btree (org_id, workspace_id, surface, name, occurred_at);

CREATE INDEX api_keys_workspace_created_idx ON public.api_keys USING btree (org_id, workspace_id, created_at DESC);

CREATE INDEX attempt_namespaces_page_idx ON public.attempt_namespaces USING btree (org_id, workspace_id, created_at, id);

CREATE INDEX audit_events_actor_created_id_idx ON public.audit_events USING btree (actor_user_id, created_at DESC, id) WHERE (actor_user_id IS NOT NULL);

CREATE INDEX audit_events_authority_created_id_idx ON public.audit_events USING btree (authority_user_id, created_at DESC, id) WHERE (authority_user_id IS NOT NULL);

CREATE UNIQUE INDEX audit_events_dedupe_key_unique ON public.audit_events USING btree (dedupe_key) WHERE (dedupe_key IS NOT NULL);

CREATE INDEX audit_events_org_created_id_idx ON public.audit_events USING btree (org_id, created_at DESC, id);

CREATE INDEX audit_events_resource_created_id_idx ON public.audit_events USING btree (resource_type, resource_id, created_at DESC, id) WHERE (resource_id IS NOT NULL);

CREATE INDEX audit_events_resource_ref_created_id_idx ON public.audit_events USING btree (resource_type, resource_ref, created_at DESC, id) WHERE (resource_ref IS NOT NULL);

CREATE INDEX auth_event_receipts_org_processed_idx ON public.auth_event_receipts USING btree (org_id, processed_at DESC) WHERE (org_id IS NOT NULL);

CREATE INDEX auth_event_receipts_resource_created_idx ON public.auth_event_receipts USING btree (resource_type, resource_id, event_created_at DESC) WHERE ((resource_type IS NOT NULL) AND (resource_id IS NOT NULL));

CREATE INDEX auth_event_receipts_resource_ordering_idx ON public.auth_event_receipts USING btree (resource_type, resource_id, resource_updated_at DESC, event_precedence DESC, external_event_id DESC) WHERE (resource_id IS NOT NULL);

CREATE UNIQUE INDEX auth_sync_operations_delegated_idempotency_unique ON public.auth_sync_operations USING btree (initiator_ref, authority_user_id, idempotency_key) WHERE ((initiator_ref IS NOT NULL) AND (authority_user_id IS NOT NULL));

CREATE UNIQUE INDEX auth_sync_operations_nonterminal_resource_unique ON public.auth_sync_operations USING btree (resource_type, resource_id) WHERE (status = ANY (ARRAY['pending'::public.auth_sync_status, 'in_progress'::public.auth_sync_status, 'outcome_unknown'::public.auth_sync_status]));

CREATE INDEX auth_sync_operations_org_created_id_idx ON public.auth_sync_operations USING btree (org_id, created_at DESC, id) WHERE (org_id IS NOT NULL);

CREATE INDEX auth_sync_operations_recovery_idx ON public.auth_sync_operations USING btree (next_attempt_at, lease_expires_at, created_at, id) WHERE (status = ANY (ARRAY['pending'::public.auth_sync_status, 'in_progress'::public.auth_sync_status, 'outcome_unknown'::public.auth_sync_status]));

CREATE UNIQUE INDEX auth_sync_operations_support_idempotency_unique ON public.auth_sync_operations USING btree (initiator_ref, idempotency_key) WHERE ((initiator_type = 'support'::public.auth_sync_initiator_type) AND (authority_user_id IS NULL));

CREATE UNIQUE INDEX auth_sync_operations_system_idempotency_unique ON public.auth_sync_operations USING btree (action, idempotency_key) WHERE (initiator_type = 'system'::public.auth_sync_initiator_type);

CREATE UNIQUE INDEX auth_sync_operations_user_idempotency_unique ON public.auth_sync_operations USING btree (initiator_user_id, idempotency_key) WHERE (initiator_type = 'user'::public.auth_sync_initiator_type);

CREATE INDEX brand_attempts_job_newest_idx ON public.brand_attempts USING btree (org_id, workspace_id, product_key, capability_key, surface, started_at DESC);

CREATE INDEX brand_attempts_kind_newest_idx ON public.brand_attempts USING btree (org_id, workspace_id, kind, started_at DESC);

CREATE UNIQUE INDEX brand_attempts_one_unended_getting_in_unique ON public.brand_attempts USING btree (org_id, workspace_id) WHERE ((kind = 'getting_in'::public.brand_attempt_kind) AND (ended_at IS NULL));

CREATE INDEX brand_attempts_unended_run_idx ON public.brand_attempts USING btree (started_at) WHERE ((ended_at IS NULL) AND (inngest_run_id IS NOT NULL));

CREATE INDEX brand_capture_requests_run_idx ON public.brand_capture_requests USING btree (org_id, workspace_id, research_run_id);

CREATE INDEX brand_capture_requests_running_claim_key_idx ON public.brand_capture_requests USING btree (claim_key) WHERE ((state = 'running'::public.brand_capture_request_state) AND (claim_key IS NOT NULL));

CREATE INDEX brand_capture_requests_waiting_created_idx ON public.brand_capture_requests USING btree (created_at) WHERE (state = 'waiting'::public.brand_capture_request_state);

CREATE INDEX brand_captures_url_fetched_idx ON public.brand_captures USING btree (url, fetched_at DESC);

CREATE UNIQUE INDEX brand_fact_evidence_source_unique ON public.brand_fact_evidence USING btree (org_id, workspace_id, fact_id, capture_id, private_url, private_sha256, simulation_run_id, attempt_id) NULLS NOT DISTINCT;

CREATE UNIQUE INDEX brand_facts_value_unique ON public.brand_facts USING btree (org_id, workspace_id, entity_id, attribute, md5((value)::text), value_entity_id) NULLS NOT DISTINCT WHERE (status = 'live'::public.brand_fact_status);

CREATE INDEX brand_research_answers_question_idx ON public.brand_research_answers USING btree (org_id, workspace_id, question, created_at DESC);

CREATE INDEX brand_research_job_pages_job_idx ON public.brand_research_job_pages USING btree (org_id, workspace_id, job_key, created_at DESC);

CREATE INDEX brand_research_runs_scope_started_idx ON public.brand_research_runs USING btree (org_id, workspace_id, started_at DESC);

CREATE INDEX brand_research_runs_unended_run_idx ON public.brand_research_runs USING btree (started_at) WHERE ((ended_at IS NULL) AND (inngest_run_id IS NOT NULL));

CREATE INDEX connected_app_auth_records_expires_idx ON public.connected_app_auth_records USING btree (expires_at);

CREATE INDEX connected_app_auth_records_grant_idx ON public.connected_app_auth_records USING btree (grant_id) WHERE (grant_id IS NOT NULL);

CREATE INDEX connected_app_auth_records_session_uid_idx ON public.connected_app_auth_records USING btree (session_uid) WHERE (kind = 'session'::public.connected_app_auth_record_kind);

CREATE UNIQUE INDEX connected_app_auth_records_user_code_idx ON public.connected_app_auth_records USING btree (user_code) WHERE (kind = 'device_code'::public.connected_app_auth_record_kind);

CREATE INDEX connected_app_authorizations_org_list ON public.connected_app_authorizations USING btree (org_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE INDEX connected_app_authorizations_user_list ON public.connected_app_authorizations USING btree (org_id, user_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE INDEX connector_accounts_seen_idx ON public.connector_accounts USING btree (org_id, workspace_id, plugin_id, last_seen_day);

CREATE UNIQUE INDEX connector_inspections_active_unique ON public.connector_inspections USING btree (org_id, workspace_id, plugin_id) WHERE (state = ANY (ARRAY['queued'::public.connector_inspection_state, 'running'::public.connector_inspection_state]));

CREATE INDEX connector_inspections_daily_finished_idx ON public.connector_inspections USING btree (finished_at, id) WHERE ((trigger = 'daily'::public.connector_inspection_trigger) AND (state = 'finished'::public.connector_inspection_state) AND (tools IS NOT NULL));

CREATE INDEX connector_inspections_lease_idx ON public.connector_inspections USING btree (lease_expires_at) WHERE (state = 'running'::public.connector_inspection_state);

CREATE INDEX connector_inspections_plugin_idx ON public.connector_inspections USING btree (org_id, workspace_id, plugin_id, created_at DESC, id DESC);

CREATE INDEX connector_inspections_queued_idx ON public.connector_inspections USING btree (created_at, id) WHERE (state = 'queued'::public.connector_inspection_state);

CREATE UNIQUE INDEX conversation_events_decision_card_unique ON public.conversation_events USING btree (org_id, workspace_id, conversation_id, ((payload ->> 'cardId'::text))) WHERE (kind = 'decision'::public.conversation_event_kind);

CREATE INDEX conversation_events_deleted_scope_conversation_idx ON public.conversation_events USING btree (org_id, workspace_id, conversation_id) WHERE (kind = 'deleted'::public.conversation_event_kind);

CREATE INDEX conversation_events_question_scope_created_idx ON public.conversation_events USING btree (org_id, workspace_id, created_at) WHERE (kind = 'question'::public.conversation_event_kind);

CREATE INDEX conversation_events_scope_conversation_id_idx ON public.conversation_events USING btree (org_id, workspace_id, conversation_id, id);

CREATE INDEX conversations_scope_user_updated_idx ON public.conversations USING btree (org_id, workspace_id, user_id, updated_at DESC);

CREATE UNIQUE INDEX feedback_placements_live_label_unique ON public.feedback_placements USING btree (org_id, workspace_id, project_id, label) WHERE (deleted_at IS NULL);

CREATE INDEX feedback_projects_live_org_created_id_idx ON public.feedback_projects USING btree (org_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE INDEX feedback_projects_live_scope_created_id_idx ON public.feedback_projects USING btree (org_id, workspace_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE INDEX feedback_reports_live_invite_created_idx ON public.feedback_reports USING btree (org_id, workspace_id, project_id, invite, created_at) WHERE ((deleted_at IS NULL) AND (invite IS NOT NULL));

CREATE INDEX feedback_reports_real_scope_project_created_idx ON public.feedback_reports USING btree (org_id, workspace_id, project_id, created_at) WHERE (is_test = false);

CREATE INDEX feedback_reports_scope_project_created_idx ON public.feedback_reports USING btree (org_id, workspace_id, project_id, created_at);

CREATE INDEX feedback_reports_scope_project_sha256_created_idx ON public.feedback_reports USING btree (org_id, workspace_id, project_id, observation_sha256, created_at);

CREATE INDEX feedback_signing_secrets_live_project_idx ON public.feedback_signing_secrets USING btree (org_id, workspace_id, project_id, created_at) WHERE (revoked_at IS NULL);

CREATE UNIQUE INDEX integration_connections_live_account_unique ON public.integration_connections USING btree (provider, external_id) WHERE (status <> 'disconnected'::public.integration_connection_status);

CREATE UNIQUE INDEX integration_connections_live_workspace_provider_unique ON public.integration_connections USING btree (workspace_id, provider) WHERE (status <> 'disconnected'::public.integration_connection_status);

CREATE INDEX integration_connections_org_workspace_created_idx ON public.integration_connections USING btree (org_id, workspace_id, created_at DESC, id DESC);

CREATE INDEX journey_alert_outcomes_active_period_idx ON public.journey_alert_outcomes USING btree (org_id, workspace_id, ended_at) INCLUDE (kind, workflow_id, result, stop_id, answer, journey_id) WHERE (kind <> 'none'::public.journey_alert_outcome_kind);

CREATE INDEX journey_alert_outcomes_period_idx ON public.journey_alert_outcomes USING btree (org_id, workspace_id, ended_at);

CREATE INDEX journey_alert_outcomes_stop_idx ON public.journey_alert_outcomes USING btree (org_id, workspace_id, stop_id, ended_at);

CREATE INDEX journey_alert_stops_created_idx ON public.journey_alert_stops USING btree (org_id, workspace_id, created_at) WHERE ((kind = 'outside'::public.journey_alert_stop_kind) OR (stop_key !~~ 'sign\_in:%'::text));

CREATE INDEX journey_alert_stops_first_seen_idx ON public.journey_alert_stops USING btree (org_id, workspace_id, first_seen_at);

CREATE INDEX journey_browser_fingerprints_call_idx ON public.journey_browser_fingerprints USING btree (org_id, workspace_id, call_id);

CREATE INDEX journey_browser_fingerprints_tab_idx ON public.journey_browser_fingerprints USING btree (org_id, workspace_id, tab_id);

CREATE INDEX journey_browser_frames_call_idx ON public.journey_browser_frames USING btree (org_id, workspace_id, call_id);

CREATE INDEX journey_browser_frames_page_idx ON public.journey_browser_frames USING btree (org_id, workspace_id, page_event_id, batch_id);

CREATE INDEX journey_browser_frames_tab_idx ON public.journey_browser_frames USING btree (org_id, workspace_id, tab_id, first_ms);

CREATE INDEX journey_events_call_idx ON public.journey_events USING btree (org_id, workspace_id, call_id);

CREATE INDEX journey_ingest_calls_linked_run_idx ON public.journey_ingest_calls USING btree (org_id, workspace_id, linked_run_id);

CREATE INDEX journey_ingest_calls_org_accepted_received_idx ON public.journey_ingest_calls USING btree (org_id, received_at) INCLUDE (accepted) WHERE (accepted > 0);

CREATE INDEX journey_ingest_calls_pending_idx ON public.journey_ingest_calls USING btree (org_id, workspace_id, received_at, id) WHERE ((linked_run_id IS NULL) AND ((accepted > 0) OR (frame_batches > 0) OR (span_records > 0) OR (log_records > 0)));

CREATE INDEX journey_ingest_calls_received_idx ON public.journey_ingest_calls USING btree (org_id, workspace_id, received_at);

CREATE INDEX journey_ingest_calls_source_received_idx ON public.journey_ingest_calls USING btree (org_id, workspace_id, source_id, received_at, id) INCLUDE (accepted);

CREATE INDEX journey_ingest_daily_counts_org_day_idx ON public.journey_ingest_daily_counts USING btree (org_id, day);

CREATE INDEX journey_linking_runs_workspace_idx ON public.journey_linking_runs USING btree (org_id, workspace_id, started_at, id);

CREATE INDEX journey_sources_live_workspace_idx ON public.journey_sources USING btree (org_id, workspace_id, created_at, id) WHERE (revoked_at IS NULL);

CREATE INDEX journey_telemetry_logs_call_idx ON public.journey_telemetry_logs USING btree (org_id, workspace_id, call_id);

CREATE INDEX journey_telemetry_logs_trace_idx ON public.journey_telemetry_logs USING btree (org_id, workspace_id, trace_id, span_id);

CREATE INDEX journey_telemetry_spans_call_idx ON public.journey_telemetry_spans USING btree (org_id, workspace_id, call_id);

CREATE INDEX journey_telemetry_work_linked_run_idx ON public.journey_telemetry_work USING btree (org_id, workspace_id, linked_run_id);

CREATE INDEX journey_telemetry_work_pending_idx ON public.journey_telemetry_work USING btree (org_id, workspace_id, call_id, trace_id) WHERE (linked_run_id IS NULL);

CREATE INDEX linked_journey_keys_journey_idx ON public.linked_journey_keys USING btree (org_id, workspace_id, journey_id);

CREATE UNIQUE INDEX linked_journey_members_event_journey_idx ON public.linked_journey_members USING btree (org_id, workspace_id, event_id) INCLUDE (journey_id);

CREATE INDEX linked_journey_members_journey_idx ON public.linked_journey_members USING btree (org_id, workspace_id, journey_id);

CREATE INDEX linked_journeys_actor_name_search_idx ON public.linked_journeys USING btree (org_id, workspace_id, lower(actor_name) text_pattern_ops);

CREATE INDEX linked_journeys_actor_received_idx ON public.linked_journeys USING btree (org_id, workspace_id, diagnostic_only, actor_kind, last_received_at DESC, id DESC) INCLUDE (events, proven, inferred, ambiguous, actor_basis, start_ms, end_ms, surfaces);

CREATE INDEX linked_journeys_anchor_event_idx ON public.linked_journeys USING btree (org_id, workspace_id, anchor_event_id);

CREATE INDEX linked_journeys_end_idx ON public.linked_journeys USING btree (org_id, workspace_id, end_ms);

CREATE INDEX linked_journeys_entry_event_idx ON public.linked_journeys USING btree (org_id, workspace_id, entry_event_id);

CREATE INDEX linked_journeys_id_search_idx ON public.linked_journeys USING btree (org_id, workspace_id, lower(id) text_pattern_ops);

CREATE INDEX linked_journeys_non_crawler_received_idx ON public.linked_journeys USING btree (org_id, workspace_id, diagnostic_only, last_received_at DESC, id DESC) INCLUDE (actor_kind, events, proven, inferred, ambiguous, actor_basis, start_ms, end_ms, surfaces) WHERE (actor_kind <> 'crawler'::public.journey_actor_kind);

CREATE INDEX linked_journeys_org_start_idx ON public.linked_journeys USING btree (org_id, start_ms);

CREATE INDEX linked_journeys_received_totals_idx ON public.linked_journeys USING btree (org_id, workspace_id, last_received_at) INCLUDE (events, proven, surfaces);

CREATE INDEX linked_journeys_run_idx ON public.linked_journeys USING btree (org_id, workspace_id, run_id);

CREATE INDEX model_spend_org_date_idx ON public.model_spend USING btree (org_id, occurred_at);

CREATE INDEX organization_invitations_email_status_expiry_id_idx ON public.organization_invitations USING btree (email, status, expires_at, id);

CREATE UNIQUE INDEX organization_invitations_live_org_email_unique ON public.organization_invitations USING btree (org_id, email) WHERE (status = ANY (ARRAY['issuing'::public.invitation_status, 'pending'::public.invitation_status]));

CREATE INDEX organization_invitations_org_created_id_idx ON public.organization_invitations USING btree (org_id, created_at DESC, id);

CREATE INDEX organization_memberships_org_status_role_id_idx ON public.organization_memberships USING btree (org_id, status, role, id);

CREATE INDEX organization_memberships_user_status_created_id_idx ON public.organization_memberships USING btree (user_id, status, created_at, id);

CREATE UNIQUE INDEX organization_provider_credentials_live_provider_unique ON public.organization_provider_credentials USING btree (org_id, provider) WHERE (deleted_at IS NULL);

CREATE INDEX plugin_bindings_plugin_idx ON public.plugin_bindings USING btree (org_id, workspace_id, plugin_id, created_at DESC, id DESC);

CREATE INDEX plugin_projection_work_lag_idx ON public.plugin_projection_work USING btree (created_at, org_id, workspace_id) WHERE (processed_run_id IS NULL);

CREATE INDEX plugin_projection_work_operation_idx ON public.plugin_projection_work USING btree (org_id, workspace_id, namespace_id, environment, hash_key_id, operation_hash, processed_run_id);

CREATE INDEX plugin_projection_work_pending_idx ON public.plugin_projection_work USING btree (org_id, workspace_id, created_at, id) WHERE (processed_run_id IS NULL);

CREATE INDEX plugins_page_idx ON public.plugins USING btree (org_id, workspace_id, created_at, id);

CREATE INDEX pr_checks_created_idx ON public.pr_checks USING btree (org_id, workspace_id, created_at DESC);

CREATE UNIQUE INDEX pr_checks_open_unique ON public.pr_checks USING btree (org_id, workspace_id, repository_id, pr_number, head_sha) WHERE (state <> 'ended'::public.pr_check_state);

CREATE UNIQUE INDEX recommendations_key_unique ON public.recommendations USING btree (org_id, workspace_id, what_happened, md5(place), scenario_id) NULLS NOT DISTINCT;

CREATE INDEX recommendations_list_idx ON public.recommendations USING btree (org_id, workspace_id, first_seen_at DESC, id DESC);

CREATE INDEX scenario_agent_models_agent_model_idx ON public.scenario_agent_models USING btree (agent_model_id);

CREATE INDEX scenario_tags_scope_tag_idx ON public.scenario_tags USING btree (org_id, workspace_id, tag_id);

CREATE INDEX scenario_versions_ask_search_idx ON public.scenario_versions USING gin (ask_text public.gin_trgm_ops);

CREATE INDEX scenarios_live_topic_idx ON public.scenarios USING btree (org_id, workspace_id, topic_id) WHERE (deleted_at IS NULL);

CREATE INDEX scenarios_live_workflow_idx ON public.scenarios USING btree (org_id, workspace_id, workflow_id) WHERE (deleted_at IS NULL);

CREATE INDEX sdk_setup_attempts_lease_idx ON public.sdk_setup_attempts USING btree (lease_expires_at) WHERE (status = 'running'::public.sdk_setup_attempt_status);

CREATE UNIQUE INDEX sdk_setup_attempts_live_unique ON public.sdk_setup_attempts USING btree (org_id, workspace_id, plan_repository_id) WHERE (status = ANY (ARRAY['queued'::public.sdk_setup_attempt_status, 'running'::public.sdk_setup_attempt_status, 'publishing'::public.sdk_setup_attempt_status]));

CREATE INDEX sdk_setup_attempts_org_cloud_created_idx ON public.sdk_setup_attempts USING btree (org_id, created_at) WHERE (mode = 'cloud'::public.sdk_setup_attempt_mode);

CREATE INDEX sdk_setup_attempts_publishing_idx ON public.sdk_setup_attempts USING btree (status_changed_at) WHERE (status = 'publishing'::public.sdk_setup_attempt_status);

CREATE INDEX sdk_setup_attempts_pull_request_idx ON public.sdk_setup_attempts USING btree (org_id, workspace_id, plan_repository_id, pr_number) WHERE (pr_number IS NOT NULL);

CREATE INDEX sdk_setup_attempts_queued_cloud_idx ON public.sdk_setup_attempts USING btree (created_at) WHERE ((mode = 'cloud'::public.sdk_setup_attempt_mode) AND (status = 'queued'::public.sdk_setup_attempt_status));

CREATE INDEX sdk_setup_attempts_running_workspace_idx ON public.sdk_setup_attempts USING btree (org_id, workspace_id) WHERE (status = 'running'::public.sdk_setup_attempt_status);

CREATE INDEX sdk_setup_plan_repositories_github_repository_idx ON public.sdk_setup_plan_repositories USING btree (org_id, workspace_id, github_repository_id);

CREATE UNIQUE INDEX simulation_data_point_coverage_current_unique ON public.simulation_data_point_coverage USING btree (org_id, workspace_id, run_id, kind) WHERE is_current;

CREATE UNIQUE INDEX simulation_data_points_current_unique ON public.simulation_data_points USING btree (org_id, workspace_id, run_id, kind, subject_product_kind, subject_product_key, subject_unlisted_name, subject_step_seq, subject_surface, subject_step_key, subject_signal_key) NULLS NOT DISTINCT WHERE is_current;

CREATE INDEX simulation_data_points_outcome_history_idx ON public.simulation_data_points USING btree (org_id, workspace_id, run_id, pass_id) INCLUDE (outcome) WHERE (kind = 'outcome'::public.simulation_data_point_kind);

CREATE INDEX simulation_executions_live_lease_idx ON public.simulation_executions USING btree (lease_expires_at) WHERE (ended_at IS NULL);

CREATE INDEX simulation_executions_org_first_started_idx ON public.simulation_executions USING btree (org_id, started_at) WHERE (attempt = 1);

CREATE INDEX simulation_install_probes_lease_idx ON public.simulation_install_probes USING btree (lease_expires_at) WHERE (state = 'running'::public.simulation_install_probe_state);

CREATE INDEX simulation_install_probes_waiting_idx ON public.simulation_install_probes USING btree (created_at) WHERE (state = 'waiting'::public.simulation_install_probe_state);

CREATE UNIQUE INDEX simulation_judged_phases_current_unique ON public.simulation_judged_phases USING btree (org_id, workspace_id, run_id) WHERE is_current;

CREATE INDEX simulation_judging_llm_calls_pass_idx ON public.simulation_judging_llm_calls USING btree (org_id, workspace_id, pass_id, created_at DESC);

CREATE UNIQUE INDEX simulation_judging_passes_current_unique ON public.simulation_judging_passes USING btree (org_id, workspace_id, run_id) WHERE is_current;

CREATE INDEX simulation_judging_passes_run_idx ON public.simulation_judging_passes USING btree (org_id, workspace_id, run_id, started_at DESC);

CREATE INDEX simulation_run_tags_scope_tag_idx ON public.simulation_run_tags USING btree (org_id, workspace_id, tag_id);

CREATE INDEX simulation_runs_analytics_series_idx ON public.simulation_runs USING btree (org_id, workspace_id, scenario_version_id, agent_model_id, created_at DESC, id DESC) WHERE ((state = 'ended'::public.simulation_run_state) AND (run_kind = 'scenario'::public.simulation_run_kind) AND (test_id IS NULL));

CREATE INDEX simulation_runs_batch_idx ON public.simulation_runs USING btree (org_id, workspace_id, batch_id, created_at DESC) WHERE (batch_id IS NOT NULL);

CREATE INDEX simulation_runs_gate_idx ON public.simulation_runs USING btree (org_id, workspace_id, workflow_version_id) WHERE (run_kind = 'gate'::public.simulation_run_kind);

CREATE INDEX simulation_runs_org_execution_quota_idx ON public.simulation_runs USING btree (org_id, created_at) WHERE ((run_kind = 'scenario'::public.simulation_run_kind) AND (test_id IS NULL));

CREATE INDEX simulation_runs_prompt_search_idx ON public.simulation_runs USING gin (prompt_text public.gin_trgm_ops);

CREATE INDEX simulation_runs_queued_created_idx ON public.simulation_runs USING btree (created_at) WHERE (state = 'queued'::public.simulation_run_state);

CREATE INDEX simulation_runs_queued_retry_not_before_idx ON public.simulation_runs USING btree (retry_not_before) WHERE ((state = 'queued'::public.simulation_run_state) AND (retry_not_before IS NOT NULL));

CREATE INDEX simulation_runs_scenario_version_idx ON public.simulation_runs USING btree (org_id, workspace_id, scenario_version_id, agent_model_id, created_at DESC) WHERE (scenario_version_id IS NOT NULL);

CREATE INDEX simulation_runs_scope_created_idx ON public.simulation_runs USING btree (org_id, workspace_id, created_at DESC);

CREATE INDEX simulation_runs_scope_ended_idx ON public.simulation_runs USING btree (org_id, workspace_id, ended_at) WHERE (state = 'ended'::public.simulation_run_state);

CREATE INDEX simulation_runs_scope_state_ending_created_idx ON public.simulation_runs USING btree (org_id, workspace_id, state, ending, created_at DESC);

CREATE INDEX simulation_runs_target_surface_idx ON public.simulation_runs USING btree (org_id, workspace_id, target_surface, created_at DESC) WHERE (target_surface IS NOT NULL);

CREATE INDEX simulation_runs_test_idx ON public.simulation_runs USING btree (test_id) WHERE (test_id IS NOT NULL);

CREATE UNIQUE INDEX simulation_starter_repositories_default_unique ON public.simulation_starter_repositories USING btree (is_default) WHERE (is_default AND (deleted_at IS NULL));

CREATE INDEX simulation_starter_repositories_lease_idx ON public.simulation_starter_repositories USING btree (lease_expires_at) WHERE (preparation_state = 'building'::public.simulation_preparation_state);

CREATE UNIQUE INDEX simulation_starter_repositories_preparation_id_unique ON public.simulation_starter_repositories USING btree (preparation_id) WHERE (preparation_id IS NOT NULL);

CREATE INDEX simulation_starter_repositories_queued_idx ON public.simulation_starter_repositories USING btree (updated_at, id) WHERE (preparation_state = 'queued'::public.simulation_preparation_state);

CREATE UNIQUE INDEX simulation_test_credentials_live_manual_env_unique ON public.simulation_test_credentials USING btree (org_id, workspace_id, env_var) WHERE ((deleted_at IS NULL) AND (surface_entity_id IS NULL));

CREATE INDEX simulation_test_credentials_live_page_idx ON public.simulation_test_credentials USING btree (org_id, workspace_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE UNIQUE INDEX simulation_test_credentials_live_surface_unique ON public.simulation_test_credentials USING btree (org_id, workspace_id, surface_entity_id) WHERE ((deleted_at IS NULL) AND (surface_entity_id IS NOT NULL));

CREATE INDEX simulation_tests_pr_check_idx ON public.simulation_tests USING btree (org_id, workspace_id, pr_check_id) WHERE (pr_check_id IS NOT NULL);

CREATE INDEX simulation_tests_recommendation_idx ON public.simulation_tests USING btree (org_id, workspace_id, recommendation_id, created_at DESC);

CREATE UNIQUE INDEX tags_live_slug_unique ON public.tags USING btree (org_id, workspace_id, slug) WHERE (deleted_at IS NULL);

CREATE INDEX topics_live_scope_created_id_idx ON public.topics USING btree (org_id, workspace_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE UNIQUE INDEX user_credentials_reset_token_hash_key ON public.user_credentials USING btree (password_reset_token_hash) WHERE (password_reset_token_hash IS NOT NULL);

CREATE UNIQUE INDEX user_credentials_verification_token_hash_key ON public.user_credentials USING btree (email_verification_token_hash) WHERE (email_verification_token_hash IS NOT NULL);

CREATE INDEX user_session_retired_tokens_session_id_idx ON public.user_session_retired_tokens USING btree (session_id);

CREATE INDEX user_sessions_user_id_live_idx ON public.user_sessions USING btree (user_id) WHERE (revoked_at IS NULL);

CREATE INDEX workflow_attempt_facts_event_idx ON public.workflow_attempt_facts USING btree (org_id, workspace_id, event_id, attempt_id);

CREATE INDEX workflow_attempts_due_idx ON public.workflow_attempts USING btree (next_evaluation_at, org_id, workspace_id) WHERE (next_evaluation_at IS NOT NULL);

CREATE INDEX workflow_attempts_due_scope_idx ON public.workflow_attempts USING btree (org_id, workspace_id, next_evaluation_at, id) WHERE (next_evaluation_at IS NOT NULL);

CREATE INDEX workflow_attempts_operation_idx ON public.workflow_attempts USING btree (org_id, workspace_id, namespace_id, environment, hash_key_id, operation_hash);

CREATE INDEX workflow_attempts_page_idx ON public.workflow_attempts USING btree (org_id, workspace_id, workflow_id, tracking_version_id, started_at, id);

CREATE INDEX workflow_event_facts_binding_idx ON public.workflow_event_facts USING btree (org_id, workspace_id, binding_id, occurred_at, event_id) WHERE (binding_id IS NOT NULL);

CREATE INDEX workflow_event_facts_invocation_idx ON public.workflow_event_facts USING btree (org_id, workspace_id, binding_id, invocation_id, event_id) WHERE (binding_id IS NOT NULL);

CREATE INDEX workflow_event_facts_operation_idx ON public.workflow_event_facts USING btree (org_id, workspace_id, namespace_id, environment, hash_key_id, operation_hash, occurred_at, event_id) WHERE (namespace_id IS NOT NULL);

CREATE INDEX workflow_tracking_versions_effective_idx ON public.workflow_tracking_versions USING btree (org_id, workspace_id, namespace_id, effective_at, id);

CREATE INDEX workflow_tracking_namespace_idx ON public.workflow_tracking_versions USING btree (org_id, workspace_id, namespace_id, version DESC);

CREATE UNIQUE INDEX workflow_versions_one_ready_unique ON public.workflow_versions USING btree (org_id, workspace_id, workflow_id) WHERE (status = 'ready'::public.workflow_version_status);

CREATE INDEX workflows_live_scope_created_idx ON public.workflows USING btree (org_id, workspace_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE INDEX workflows_live_scope_product_idx ON public.workflows USING btree (org_id, workspace_id, product_key) WHERE (deleted_at IS NULL);

CREATE INDEX workflows_title_search_idx ON public.workflows USING gin (title public.gin_trgm_ops) WHERE (deleted_at IS NULL);

CREATE INDEX workspaces_live_domain_org_idx ON public.workspaces USING btree (normalized_domain, org_id) WHERE (deleted_at IS NULL);

CREATE INDEX workspaces_live_org_created_id_idx ON public.workspaces USING btree (org_id, created_at, id) WHERE (deleted_at IS NULL);

CREATE UNIQUE INDEX workspaces_live_org_domain_unique ON public.workspaces USING btree (org_id, normalized_domain) WHERE (deleted_at IS NULL);

ALTER TABLE ONLY public.agent_readiness_scan_evidence
    ADD CONSTRAINT agent_readiness_scan_evidence_scan_fkey FOREIGN KEY (org_id, workspace_id, scan_id) REFERENCES public.agent_readiness_scans(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_scan_surfaces
    ADD CONSTRAINT agent_readiness_scan_surfaces_scan_fkey FOREIGN KEY (org_id, workspace_id, scan_id) REFERENCES public.agent_readiness_scans(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_scans
    ADD CONSTRAINT agent_readiness_scans_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_scans
    ADD CONSTRAINT agent_readiness_scans_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_scans
    ADD CONSTRAINT agent_readiness_scans_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_setting_urls
    ADD CONSTRAINT agent_readiness_setting_urls_settings_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.agent_readiness_settings(org_id, workspace_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_settings
    ADD CONSTRAINT agent_readiness_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_readiness_settings
    ADD CONSTRAINT agent_readiness_settings_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_tool_calls
    ADD CONSTRAINT agent_tool_calls_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.agent_tool_payloads
    ADD CONSTRAINT agent_tool_payloads_call_fkey FOREIGN KEY (org_id, workspace_id, event_id) REFERENCES public.agent_tool_calls(org_id, workspace_id, event_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id);

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_org_id_workspace_id_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_revoked_by_user_id_fkey FOREIGN KEY (revoked_by_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.attempt_namespace_sources
    ADD CONSTRAINT attempt_namespace_sources_org_id_workspace_id_namespace_id_fkey FOREIGN KEY (org_id, workspace_id, namespace_id) REFERENCES public.attempt_namespaces(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.attempt_namespace_sources
    ADD CONSTRAINT attempt_namespace_sources_org_id_workspace_id_source_id_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.attempt_namespaces
    ADD CONSTRAINT attempt_namespaces_org_id_workspace_id_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_authority_user_id_fkey FOREIGN KEY (authority_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_event_receipts
    ADD CONSTRAINT auth_event_receipts_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sync_operations
    ADD CONSTRAINT auth_sync_operations_authority_user_id_fkey FOREIGN KEY (authority_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sync_operations
    ADD CONSTRAINT auth_sync_operations_initiator_user_id_fkey FOREIGN KEY (initiator_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sync_operations
    ADD CONSTRAINT auth_sync_operations_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sync_operations
    ADD CONSTRAINT auth_sync_operations_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_attempts
    ADD CONSTRAINT brand_attempts_research_run_fkey FOREIGN KEY (org_id, workspace_id, research_run_id) REFERENCES public.brand_research_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_attempts
    ADD CONSTRAINT brand_attempts_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_capture_requests
    ADD CONSTRAINT brand_capture_requests_run_fkey FOREIGN KEY (org_id, workspace_id, research_run_id) REFERENCES public.brand_research_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_entities
    ADD CONSTRAINT brand_entities_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_attempt_fkey FOREIGN KEY (org_id, workspace_id, attempt_id) REFERENCES public.brand_attempts(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_capture_id_fkey FOREIGN KEY (capture_id) REFERENCES public.brand_captures(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_fact_fkey FOREIGN KEY (org_id, workspace_id, fact_id) REFERENCES public.brand_facts(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_fact_evidence
    ADD CONSTRAINT brand_fact_evidence_run_fkey FOREIGN KEY (org_id, workspace_id, simulation_run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_facts
    ADD CONSTRAINT brand_facts_entity_fkey FOREIGN KEY (org_id, workspace_id, entity_id) REFERENCES public.brand_entities(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_facts
    ADD CONSTRAINT brand_facts_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_facts
    ADD CONSTRAINT brand_facts_value_entity_fkey FOREIGN KEY (org_id, workspace_id, value_entity_id) REFERENCES public.brand_entities(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_research_answers
    ADD CONSTRAINT brand_research_answers_run_fkey FOREIGN KEY (org_id, workspace_id, research_run_id) REFERENCES public.brand_research_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_research_job_pages
    ADD CONSTRAINT brand_research_job_pages_run_fkey FOREIGN KEY (org_id, workspace_id, research_run_id) REFERENCES public.brand_research_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_research_runs
    ADD CONSTRAINT brand_research_runs_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.brand_vault_versions
    ADD CONSTRAINT brand_vault_versions_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connected_app_authorizations
    ADD CONSTRAINT connected_app_authorizations_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connected_app_authorizations
    ADD CONSTRAINT connected_app_authorizations_org_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connected_app_authorizations
    ADD CONSTRAINT connected_app_authorizations_user_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_accounts
    ADD CONSTRAINT connector_accounts_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_inspections
    ADD CONSTRAINT connector_inspections_plugin_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_inspections
    ADD CONSTRAINT connector_inspections_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_inspections
    ADD CONSTRAINT connector_inspections_surface_fkey FOREIGN KEY (org_id, workspace_id, surface_id) REFERENCES public.brand_entities(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_oauth_clients
    ADD CONSTRAINT connector_oauth_clients_plugin_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_tool_days
    ADD CONSTRAINT connector_tool_days_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_usage_cursors
    ADD CONSTRAINT connector_usage_cursors_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_usage_cursors
    ADD CONSTRAINT connector_usage_cursors_org_id_workspace_id_source_id_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.connector_usage_days
    ADD CONSTRAINT connector_usage_days_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_conversation_fkey FOREIGN KEY (org_id, workspace_id, conversation_id) REFERENCES public.conversations(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_page_views
    ADD CONSTRAINT feedback_page_views_placement_fkey FOREIGN KEY (org_id, workspace_id, project_id, placement_id) REFERENCES public.feedback_placements(org_id, workspace_id, project_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_placements
    ADD CONSTRAINT feedback_placements_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_placements
    ADD CONSTRAINT feedback_placements_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_placements
    ADD CONSTRAINT feedback_placements_project_fkey FOREIGN KEY (org_id, workspace_id, project_id) REFERENCES public.feedback_projects(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_projects
    ADD CONSTRAINT feedback_projects_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_refusals
    ADD CONSTRAINT feedback_refusals_project_fkey FOREIGN KEY (org_id, workspace_id, project_id) REFERENCES public.feedback_projects(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_report_redactions
    ADD CONSTRAINT feedback_report_redactions_report_fkey FOREIGN KEY (org_id, workspace_id, report_id) REFERENCES public.feedback_reports(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_reports
    ADD CONSTRAINT feedback_reports_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_reports
    ADD CONSTRAINT feedback_reports_project_fkey FOREIGN KEY (org_id, workspace_id, project_id) REFERENCES public.feedback_projects(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_signing_secrets
    ADD CONSTRAINT feedback_signing_secrets_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_signing_secrets
    ADD CONSTRAINT feedback_signing_secrets_project_fkey FOREIGN KEY (org_id, workspace_id, project_id) REFERENCES public.feedback_projects(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_signing_secrets
    ADD CONSTRAINT feedback_signing_secrets_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.feedback_slugs
    ADD CONSTRAINT feedback_slugs_project_fkey FOREIGN KEY (org_id, workspace_id, project_id) REFERENCES public.feedback_projects(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT integration_connections_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT integration_connections_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT integration_connections_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_stop_fkey FOREIGN KEY (org_id, workspace_id, stop_id) REFERENCES public.journey_alert_stops(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_workflow_fkey FOREIGN KEY (org_id, workspace_id, workflow_id) REFERENCES public.workflows(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_workflow_version_fkey FOREIGN KEY (org_id, workspace_id, workflow_id, workflow_version_id) REFERENCES public.workflow_versions(org_id, workspace_id, workflow_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_outcomes
    ADD CONSTRAINT journey_alert_outcomes_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_stops
    ADD CONSTRAINT journey_alert_stops_workflow_fkey FOREIGN KEY (org_id, workspace_id, workflow_id) REFERENCES public.workflows(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_alert_stops
    ADD CONSTRAINT journey_alert_stops_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_browser_fingerprints
    ADD CONSTRAINT journey_browser_fingerprints_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_browser_frames
    ADD CONSTRAINT journey_browser_frames_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_events
    ADD CONSTRAINT journey_events_call_fkey FOREIGN KEY (org_id, workspace_id, call_id) REFERENCES public.journey_ingest_calls(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_events
    ADD CONSTRAINT journey_events_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_ingest_calls
    ADD CONSTRAINT journey_ingest_calls_linked_run_fkey FOREIGN KEY (org_id, workspace_id, linked_run_id) REFERENCES public.journey_linking_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_ingest_calls
    ADD CONSTRAINT journey_ingest_calls_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_linking_coverage
    ADD CONSTRAINT journey_linking_coverage_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.journey_linking_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_linking_revisions
    ADD CONSTRAINT journey_linking_revisions_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.journey_linking_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_linking_runs
    ADD CONSTRAINT journey_linking_runs_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_sources
    ADD CONSTRAINT journey_sources_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_telemetry_logs
    ADD CONSTRAINT journey_telemetry_logs_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_telemetry_spans
    ADD CONSTRAINT journey_telemetry_spans_source_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_telemetry_work
    ADD CONSTRAINT journey_telemetry_work_call_fkey FOREIGN KEY (org_id, workspace_id, call_id) REFERENCES public.journey_ingest_calls(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.journey_telemetry_work
    ADD CONSTRAINT journey_telemetry_work_run_fkey FOREIGN KEY (org_id, workspace_id, linked_run_id) REFERENCES public.journey_linking_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.linked_journey_keys
    ADD CONSTRAINT linked_journey_keys_journey_fkey FOREIGN KEY (org_id, workspace_id, journey_id) REFERENCES public.linked_journeys(org_id, workspace_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.linked_journey_members
    ADD CONSTRAINT linked_journey_members_journey_fkey FOREIGN KEY (org_id, workspace_id, journey_id) REFERENCES public.linked_journeys(org_id, workspace_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.linked_journeys
    ADD CONSTRAINT linked_journeys_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.journey_linking_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.onboarding
    ADD CONSTRAINT onboarding_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.onboarding
    ADD CONSTRAINT onboarding_step_changed_by_fkey FOREIGN KEY (step_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.onboarding
    ADD CONSTRAINT onboarding_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_invitations
    ADD CONSTRAINT organization_invitations_supersedes_fk FOREIGN KEY (supersedes_invitation_id, org_id, email) REFERENCES public.organization_invitations(id, org_id, email) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_provider_credentials
    ADD CONSTRAINT organization_provider_credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_provider_credentials
    ADD CONSTRAINT organization_provider_credentials_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organization_provider_credentials
    ADD CONSTRAINT organization_provider_credentials_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_bindings
    ADD CONSTRAINT plugin_bindings_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_bindings
    ADD CONSTRAINT plugin_bindings_org_id_workspace_id_plugin_id_release_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id, release_id) REFERENCES public.plugin_releases(org_id, workspace_id, plugin_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_bindings
    ADD CONSTRAINT plugin_bindings_org_id_workspace_id_source_id_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_performance_runs
    ADD CONSTRAINT plugin_performance_runs_org_id_workspace_id_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_performance_runs
    ADD CONSTRAINT plugin_performance_runs_org_id_workspace_id_prior_run_id_fkey FOREIGN KEY (org_id, workspace_id, prior_run_id) REFERENCES public.plugin_performance_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_projection_work
    ADD CONSTRAINT plugin_projection_work_org_id_workspace_id_event_id_fkey FOREIGN KEY (org_id, workspace_id, event_id) REFERENCES public.workflow_event_facts(org_id, workspace_id, event_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_projection_work
    ADD CONSTRAINT plugin_projection_work_org_id_workspace_id_namespace_id_fkey FOREIGN KEY (org_id, workspace_id, namespace_id) REFERENCES public.attempt_namespaces(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_projection_work
    ADD CONSTRAINT plugin_projection_work_run_fkey FOREIGN KEY (org_id, workspace_id, processed_run_id) REFERENCES public.plugin_performance_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugin_releases
    ADD CONSTRAINT plugin_releases_org_id_workspace_id_plugin_id_fkey FOREIGN KEY (org_id, workspace_id, plugin_id) REFERENCES public.plugins(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugins
    ADD CONSTRAINT plugins_mcp_surface_fkey FOREIGN KEY (org_id, workspace_id, mcp_surface_id) REFERENCES public.brand_entities(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.plugins
    ADD CONSTRAINT plugins_org_id_workspace_id_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.pr_checks
    ADD CONSTRAINT pr_checks_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.recommendations
    ADD CONSTRAINT recommendations_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_agent_models
    ADD CONSTRAINT scenario_agent_models_agent_model_id_fkey FOREIGN KEY (agent_model_id) REFERENCES public.simulation_agent_models(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_agent_models
    ADD CONSTRAINT scenario_agent_models_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_agent_models
    ADD CONSTRAINT scenario_agent_models_scenario_fkey FOREIGN KEY (org_id, workspace_id, scenario_id) REFERENCES public.scenarios(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_tags
    ADD CONSTRAINT scenario_tags_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_tags
    ADD CONSTRAINT scenario_tags_scenario_fkey FOREIGN KEY (org_id, workspace_id, scenario_id) REFERENCES public.scenarios(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_tags
    ADD CONSTRAINT scenario_tags_tag_fkey FOREIGN KEY (org_id, workspace_id, tag_id) REFERENCES public.tags(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_versions
    ADD CONSTRAINT scenario_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenario_versions
    ADD CONSTRAINT scenario_versions_scenario_fkey FOREIGN KEY (org_id, workspace_id, scenario_id) REFERENCES public.scenarios(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_starter_repository_id_fkey FOREIGN KEY (starter_repository_id) REFERENCES public.simulation_starter_repositories(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_topic_fkey FOREIGN KEY (org_id, workspace_id, topic_id) REFERENCES public.topics(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_workflow_fkey FOREIGN KEY (org_id, workspace_id, workflow_id, product_key) REFERENCES public.workflows(org_id, workspace_id, id, product_key) ON DELETE RESTRICT;

ALTER TABLE ONLY public.scenarios
    ADD CONSTRAINT scenarios_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_attempts
    ADD CONSTRAINT sdk_setup_attempts_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_attempts
    ADD CONSTRAINT sdk_setup_attempts_plan_repository_fkey FOREIGN KEY (org_id, workspace_id, plan_repository_id) REFERENCES public.sdk_setup_plan_repositories(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_attempts
    ADD CONSTRAINT sdk_setup_attempts_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_plan_fkey FOREIGN KEY (org_id, workspace_id, plan_id) REFERENCES public.sdk_setup_plans(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plan_repositories
    ADD CONSTRAINT sdk_setup_plan_repositories_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.integration_connections(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_plans
    ADD CONSTRAINT sdk_setup_plans_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_services
    ADD CONSTRAINT sdk_setup_services_journey_source_fkey FOREIGN KEY (org_id, workspace_id, journey_source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.sdk_setup_services
    ADD CONSTRAINT sdk_setup_services_plan_repository_fkey FOREIGN KEY (org_id, workspace_id, plan_repository_id) REFERENCES public.sdk_setup_plan_repositories(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_agent_models
    ADD CONSTRAINT simulation_agent_models_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.simulation_agents(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_agent_models
    ADD CONSTRAINT simulation_agent_models_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_agents
    ADD CONSTRAINT simulation_agents_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_artifacts
    ADD CONSTRAINT simulation_artifacts_execution_fkey FOREIGN KEY (org_id, workspace_id, run_id, execution_id) REFERENCES public.simulation_executions(org_id, workspace_id, run_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_data_point_coverage
    ADD CONSTRAINT simulation_data_point_coverage_pass_fkey FOREIGN KEY (org_id, workspace_id, pass_id) REFERENCES public.simulation_judging_passes(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_data_point_coverage
    ADD CONSTRAINT simulation_data_point_coverage_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_pass_fkey FOREIGN KEY (org_id, workspace_id, pass_id) REFERENCES public.simulation_judging_passes(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_data_points
    ADD CONSTRAINT simulation_data_points_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_execution_usage
    ADD CONSTRAINT simulation_execution_usage_execution_fkey FOREIGN KEY (org_id, workspace_id, run_id, execution_id) REFERENCES public.simulation_executions(org_id, workspace_id, run_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_executions
    ADD CONSTRAINT simulation_executions_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judged_phases
    ADD CONSTRAINT simulation_judged_phases_org_id_workspace_id_pass_id_fkey FOREIGN KEY (org_id, workspace_id, pass_id) REFERENCES public.simulation_judging_passes(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judged_phases
    ADD CONSTRAINT simulation_judged_phases_org_id_workspace_id_run_id_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judging_llm_calls
    ADD CONSTRAINT simulation_judging_llm_calls_pass_fkey FOREIGN KEY (org_id, workspace_id, pass_id) REFERENCES public.simulation_judging_passes(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_execution_fkey FOREIGN KEY (org_id, workspace_id, run_id, execution_id) REFERENCES public.simulation_executions(org_id, workspace_id, run_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_judging_passes
    ADD CONSTRAINT simulation_judging_passes_vault_fkey FOREIGN KEY (org_id, workspace_id, brand_vault_version_id) REFERENCES public.brand_vault_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_run_batches
    ADD CONSTRAINT simulation_run_batches_org_id_workspace_id_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.simulation_run_tags
    ADD CONSTRAINT simulation_run_tags_run_fkey FOREIGN KEY (org_id, workspace_id, run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_run_tags
    ADD CONSTRAINT simulation_run_tags_tag_fkey FOREIGN KEY (org_id, workspace_id, tag_id) REFERENCES public.tags(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.simulation_agents(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_agent_model_id_fkey FOREIGN KEY (agent_model_id) REFERENCES public.simulation_agent_models(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_byok_provider_credential_id_fkey FOREIGN KEY (byok_provider_credential_id) REFERENCES public.organization_provider_credentials(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_current_execution_fkey FOREIGN KEY (org_id, workspace_id, id, current_execution_id) REFERENCES public.simulation_executions(org_id, workspace_id, run_id, id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_scenario_version_fkey FOREIGN KEY (org_id, workspace_id, scenario_version_id) REFERENCES public.scenario_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_starter_repository_id_fkey FOREIGN KEY (starter_repository_id) REFERENCES public.simulation_starter_repositories(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_test_fkey FOREIGN KEY (org_id, workspace_id, test_id) REFERENCES public.simulation_tests(org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_topic_fkey FOREIGN KEY (org_id, workspace_id, topic_id) REFERENCES public.topics(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_vault_fkey FOREIGN KEY (org_id, workspace_id, brand_vault_version_id) REFERENCES public.brand_vault_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_workflow_version_fkey FOREIGN KEY (org_id, workspace_id, workflow_version_id) REFERENCES public.workflow_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_runs
    ADD CONSTRAINT simulation_runs_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_settings
    ADD CONSTRAINT simulation_settings_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_stages
    ADD CONSTRAINT simulation_stages_execution_fkey FOREIGN KEY (org_id, workspace_id, run_id, execution_id) REFERENCES public.simulation_executions(org_id, workspace_id, run_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_starter_repositories
    ADD CONSTRAINT simulation_starter_repositories_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_attempt_fkey FOREIGN KEY (org_id, workspace_id, made_in_attempt_id) REFERENCES public.brand_attempts(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_surface_fkey FOREIGN KEY (org_id, workspace_id, surface_entity_id) REFERENCES public.brand_entities(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_test_credentials
    ADD CONSTRAINT simulation_test_credentials_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.simulation_tests
    ADD CONSTRAINT simulation_tests_pr_check_fkey FOREIGN KEY (org_id, workspace_id, pr_check_id) REFERENCES public.pr_checks(org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_tests
    ADD CONSTRAINT simulation_tests_recommendation_fkey FOREIGN KEY (org_id, workspace_id, recommendation_id) REFERENCES public.recommendations(org_id, workspace_id, id);

ALTER TABLE ONLY public.simulation_tests
    ADD CONSTRAINT simulation_tests_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id);

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_credentials
    ADD CONSTRAINT user_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_session_retired_tokens
    ADD CONSTRAINT user_session_retired_tokens_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.user_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_tour_progress
    ADD CONSTRAINT user_tour_progress_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempt_facts
    ADD CONSTRAINT workflow_attempt_facts_org_id_workspace_id_attempt_id_fkey FOREIGN KEY (org_id, workspace_id, attempt_id) REFERENCES public.workflow_attempts(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempt_facts
    ADD CONSTRAINT workflow_attempt_facts_org_id_workspace_id_event_id_fkey FOREIGN KEY (org_id, workspace_id, event_id) REFERENCES public.workflow_event_facts(org_id, workspace_id, event_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempt_facts
    ADD CONSTRAINT workflow_attempt_facts_org_id_workspace_id_projection_run__fkey FOREIGN KEY (org_id, workspace_id, projection_run_id) REFERENCES public.plugin_performance_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_namespace_id_fkey FOREIGN KEY (org_id, workspace_id, namespace_id) REFERENCES public.attempt_namespaces(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_projection_run_id_fkey FOREIGN KEY (org_id, workspace_id, projection_run_id) REFERENCES public.plugin_performance_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_start_event_id_fkey FOREIGN KEY (org_id, workspace_id, start_event_id) REFERENCES public.workflow_event_facts(org_id, workspace_id, event_id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_tracking_version_id_fkey FOREIGN KEY (org_id, workspace_id, tracking_version_id) REFERENCES public.workflow_tracking_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_attempts
    ADD CONSTRAINT workflow_attempts_org_id_workspace_id_workflow_id_fkey FOREIGN KEY (org_id, workspace_id, workflow_id) REFERENCES public.workflows(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_event_facts
    ADD CONSTRAINT workflow_event_facts_org_id_workspace_id_binding_id_fkey FOREIGN KEY (org_id, workspace_id, binding_id) REFERENCES public.plugin_bindings(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_event_facts
    ADD CONSTRAINT workflow_event_facts_org_id_workspace_id_grant_id_fkey FOREIGN KEY (org_id, workspace_id, grant_id) REFERENCES public.attempt_namespace_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_event_facts
    ADD CONSTRAINT workflow_event_facts_org_id_workspace_id_namespace_id_fkey FOREIGN KEY (org_id, workspace_id, namespace_id) REFERENCES public.attempt_namespaces(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_event_facts
    ADD CONSTRAINT workflow_event_facts_org_id_workspace_id_source_id_fkey FOREIGN KEY (org_id, workspace_id, source_id) REFERENCES public.journey_sources(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_tracking_versions
    ADD CONSTRAINT workflow_tracking_versions_org_id_workspace_id_namespac_fkey FOREIGN KEY (org_id, workspace_id, namespace_id) REFERENCES public.attempt_namespaces(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_tracking_versions
    ADD CONSTRAINT workflow_tracking_versions_org_id_workspace_id_workflow_fkey FOREIGN KEY (org_id, workspace_id, workflow_id, workflow_version_id) REFERENCES public.workflow_versions(org_id, workspace_id, workflow_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_surfaces_removed
    ADD CONSTRAINT workflow_surfaces_removed_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_proven_attempt_fkey FOREIGN KEY (org_id, workspace_id, proven_attempt_id) REFERENCES public.brand_attempts(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_proven_run_fkey FOREIGN KEY (org_id, workspace_id, proven_run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_shortest_run_fkey FOREIGN KEY (org_id, workspace_id, shortest_run_id) REFERENCES public.simulation_runs(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_starter_repository_id_fkey FOREIGN KEY (starter_repository_id) REFERENCES public.simulation_starter_repositories(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_status_changed_by_fkey FOREIGN KEY (status_changed_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_vault_fkey FOREIGN KEY (org_id, workspace_id, brand_vault_version_id) REFERENCES public.brand_vault_versions(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_workflow_fkey FOREIGN KEY (org_id, workspace_id, workflow_id) REFERENCES public.workflows(org_id, workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_workspace_fkey FOREIGN KEY (org_id, workspace_id) REFERENCES public.workspaces(org_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;

INSERT INTO public.simulation_starter_repositories
    (name, display_name, url, ref, setup_command, frameworks, is_default, preparation_state, preparation_must_build)
VALUES ('nextjs', 'Next.js starter', 'https://github.com/agentrail-co/starter-nextjs',
        'main', 'npm ci', ARRAY['Next.js', 'React', 'Tailwind CSS'], true, 'queued', true);
`,
    )
    .execute(db);
}

// Drop all related tables together so foreign keys are internal to this
// operation. Leave the shared pg_trgm extension and unrelated objects alone.
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE
      public.agent_readiness_scan_evidence,
      public.agent_readiness_scan_surfaces,
      public.agent_readiness_scans,
      public.agent_readiness_setting_urls,
      public.agent_readiness_settings,
      public.agent_tool_calls,
      public.agent_tool_payloads,
      public.api_keys,
      public.attempt_namespace_sources,
      public.attempt_namespaces,
      public.audit_events,
      public.auth_event_receipts,
      public.auth_sync_checkpoints,
      public.auth_sync_operations,
      public.brand_attempts,
      public.brand_capture_requests,
      public.brand_captures,
      public.brand_entities,
      public.brand_fact_evidence,
      public.brand_facts,
      public.brand_research_answers,
      public.brand_research_job_pages,
      public.brand_research_runs,
      public.brand_vault_versions,
      public.connected_app_auth_records,
      public.connected_app_authorizations,
      public.connector_accounts,
      public.connector_inspections,
      public.connector_oauth_clients,
      public.connector_tool_days,
      public.connector_usage_cursors,
      public.connector_usage_days,
      public.conversation_events,
      public.conversations,
      public.feedback_page_views,
      public.feedback_placements,
      public.feedback_projects,
      public.feedback_refusals,
      public.feedback_report_redactions,
      public.feedback_reports,
      public.feedback_signing_secrets,
      public.feedback_slugs,
      public.integration_connections,
      public.journey_alert_outcomes,
      public.journey_alert_stops,
      public.journey_browser_fingerprints,
      public.journey_browser_frames,
      public.journey_events,
      public.journey_ingest_calls,
      public.journey_ingest_daily_counts,
      public.journey_linking_coverage,
      public.journey_linking_revisions,
      public.journey_linking_runs,
      public.journey_sources,
      public.journey_telemetry_logs,
      public.journey_telemetry_spans,
      public.journey_telemetry_work,
      public.linked_journey_keys,
      public.linked_journey_members,
      public.linked_journeys,
      public.model_spend,
      public.onboarding,
      public.organization_invitations,
      public.organization_memberships,
      public.organization_provider_credentials,
      public.organizations,
      public.plugin_bindings,
      public.plugin_performance_runs,
      public.plugin_projection_work,
      public.plugin_releases,
      public.plugins,
      public.pr_checks,
      public.recommendations,
      public.scenario_agent_models,
      public.scenario_tags,
      public.scenario_versions,
      public.scenarios,
      public.sdk_setup_attempts,
      public.sdk_setup_plan_repositories,
      public.sdk_setup_plans,
      public.sdk_setup_services,
      public.simulation_agent_models,
      public.simulation_agents,
      public.simulation_artifacts,
      public.simulation_data_point_coverage,
      public.simulation_data_points,
      public.simulation_execution_usage,
      public.simulation_executions,
      public.simulation_install_probes,
      public.simulation_judged_phases,
      public.simulation_judging_llm_calls,
      public.simulation_judging_passes,
      public.simulation_run_batches,
      public.simulation_run_tags,
      public.simulation_runs,
      public.simulation_settings,
      public.simulation_stages,
      public.simulation_starter_repositories,
      public.simulation_test_credentials,
      public.simulation_tests,
      public.tags,
      public.topics,
      public.user_credentials,
      public.user_session_retired_tokens,
      public.user_sessions,
      public.user_tour_progress,
      public.users,
      public.workflow_attempt_facts,
      public.workflow_attempts,
      public.workflow_event_facts,
      public.workflow_surfaces_removed,
      public.workflow_tracking_versions,
      public.workflow_versions,
      public.workflows,
      public.workspaces;
    DROP TYPE
      public.agent_readiness_coverage,
      public.agent_readiness_scan_ending,
      public.agent_readiness_scan_state,
      public.agent_readiness_scan_trigger,
      public.agent_readiness_surface_kind,
      public.agent_tool_client_class,
      public.agent_tool_outcome,
      public.agent_tool_surface,
      public.api_key_permission,
      public.attempt_producer_role,
      public.audit_actor_type,
      public.auth_event_result,
      public.auth_event_type,
      public.auth_sync_action,
      public.auth_sync_initiator_type,
      public.auth_sync_resource_type,
      public.auth_sync_status,
      public.authentication_mode,
      public.brand_attempt_kind,
      public.brand_attempt_result,
      public.brand_attribute,
      public.brand_capture_reader,
      public.brand_capture_request_state,
      public.brand_entity_kind,
      public.brand_fact_origin,
      public.brand_fact_status,
      public.brand_research_confidence,
      public.brand_research_trigger,
      public.connected_app_auth_record_kind,
      public.connected_app_interface,
      public.connector_client,
      public.connector_inspection_outcome,
      public.connector_inspection_state,
      public.connector_inspection_trigger,
      public.connector_tool_method,
      public.conversation_event_kind,
      public.feedback_category,
      public.feedback_outcome,
      public.feedback_project_status,
      public.feedback_provenance,
      public.feedback_redaction_kind,
      public.feedback_route,
      public.feedback_surface,
      public.integration_connection_status,
      public.integration_end_reason,
      public.integration_provider,
      public.invitation_status,
      public.journey_actor_basis,
      public.journey_actor_kind,
      public.journey_alert_entry_surface,
      public.journey_alert_outcome_kind,
      public.journey_alert_replay_reason,
      public.journey_alert_replay_state,
      public.journey_alert_result,
      public.journey_alert_slack_state,
      public.journey_alert_stop_kind,
      public.journey_alert_stop_state,
      public.journey_anchor_basis,
      public.journey_coverage_state,
      public.journey_link_refusal,
      public.journey_member_state,
      public.journey_revision_kind,
      public.journey_source_kind,
      public.journey_surface,
      public.membership_status,
      public.model_spend_feature,
      public.model_spend_resource_type,
      public.model_spend_source,
      public.onboarding_step,
      public.organization_role,
      public.organization_status,
      public.plugin_environment,
      public.plugin_performance_run_state,
      public.plugin_platform,
      public.pr_check_conclusion,
      public.pr_check_reason,
      public.pr_check_state,
      public.recommendation_cause,
      public.recommendation_stage,
      public.recommendation_status,
      public.recommendation_what_happened,
      public.scenario_kind,
      public.scenario_starter_mode,
      public.sdk_setup_attempt_failure,
      public.sdk_setup_attempt_mode,
      public.sdk_setup_attempt_status,
      public.sdk_setup_discovery_failure,
      public.sdk_setup_discovery_status,
      public.sdk_setup_hosts_from,
      public.sdk_setup_pr_state,
      public.sdk_setup_sdk_package,
      public.sdk_setup_service_kind,
      public.sdk_setup_service_runtime,
      public.session_cookie_policy,
      public.simulation_artifact_kind,
      public.simulation_ask_type,
      public.simulation_cadence,
      public.simulation_claimed_outcome,
      public.simulation_coverage_failure_type,
      public.simulation_coverage_outcome,
      public.simulation_data_point_kind,
      public.simulation_execution_closer,
      public.simulation_failure_kind,
      public.simulation_fault_class,
      public.simulation_gate_run,
      public.simulation_install_probe_state,
      public.simulation_judged_product_kind,
      public.simulation_judging_state,
      public.simulation_judging_status,
      public.simulation_key_placement,
      public.simulation_llm_validator_status,
      public.simulation_mcp_setting,
      public.simulation_no_choice_reason,
      public.simulation_outcome,
      public.simulation_preparation_state,
      public.simulation_record_observability,
      public.simulation_run_ending,
      public.simulation_run_kind,
      public.simulation_run_state,
      public.simulation_run_validity,
      public.simulation_signal_verdict,
      public.simulation_stage,
      public.simulation_surface,
      public.simulation_test_credential_kind,
      public.simulation_test_side,
      public.user_status,
      public.user_tour_status,
      public.workflow_attempt_diagnostic,
      public.workflow_attempt_state,
      public.workflow_attention_reason,
      public.workflow_browser_setup,
      public.workflow_product_start,
      public.workflow_version_basis,
      public.workflow_version_status;
  `.execute(db);
}
