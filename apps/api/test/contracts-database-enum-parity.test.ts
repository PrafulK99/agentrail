import {
  JOURNEY_ALERT_STOP_STATES,
  AGENT_TOOL_CLIENT_CLASSES,
  AGENT_TOOL_OUTCOMES,
  AGENT_TOOL_SURFACES,
  ATTEMPT_PRODUCER_ROLES,
  WORKFLOW_ATTEMPT_STATES,
  WORKFLOW_ATTEMPT_DIAGNOSTICS,
  PLUGIN_PERFORMANCE_RUN_STATES,
  PLUGIN_ENVIRONMENTS,
  PLUGIN_PLATFORMS,
  AGENT_READINESS_COVERAGES,
  AGENT_READINESS_SCAN_ENDINGS,
  AGENT_READINESS_SCAN_STATES,
  AGENT_READINESS_SCAN_TRIGGERS,
  AGENT_READINESS_SURFACE_KINDS,
  API_KEY_PERMISSIONS,
  AUDIT_ACTOR_TYPES,
  AUTHENTICATION_MODES,
  AUTH_EVENT_RESULTS,
  AUTH_EVENT_TYPES,
  AUTH_SYNC_ACTIONS,
  AUTH_SYNC_INITIATORS,
  AUTH_SYNC_RESOURCES,
  AUTH_SYNC_STATUSES,
  BRAND_ENTITY_KINDS,
  BRAND_ATTRIBUTES,
  BRAND_FACT_STATUSES,
  BRAND_FACT_ORIGINS,
  BRAND_RESEARCH_CONFIDENCES,
  BRAND_RESEARCH_TRIGGERS,
  BRAND_CAPTURE_REQUEST_STATES,
  BRAND_ATTEMPT_KINDS,
  BRAND_CAPTURE_READERS,
  BRAND_ATTEMPT_RESULTS,
  CONNECTED_APP_INTERFACES,
  CONVERSATION_EVENT_KINDS,
  FEEDBACK_PROJECT_STATUSES,
  FEEDBACK_OUTCOMES,
  FEEDBACK_CATEGORIES,
  FEEDBACK_SURFACES,
  FEEDBACK_ROUTES,
  FEEDBACK_PROVENANCES,
  FEEDBACK_REDACTION_KINDS,
  INTEGRATION_CONNECTION_STATUSES,
  INTEGRATION_PROVIDERS,
  INTERNAL_INVITATION_STATUSES,
  MEMBERSHIP_STATUSES,
  ONBOARDING_STEPS,
  ORGANIZATION_ROLES,
  ORGANIZATION_STATUSES,
  SIMULATION_ARTIFACT_KINDS,
  SIMULATION_CADENCES,
  SIMULATION_RUN_ENDINGS,
  SIMULATION_RUN_STATES,
  SIMULATION_STAGES,
  USER_STATUSES,
  USER_TOUR_STATUSES,
  JOURNEY_ACTOR_KINDS,
  JOURNEY_ACTOR_BASES,
  JOURNEY_SOURCE_KINDS,
  JOURNEY_SURFACES,
  SCENARIO_KINDS,
  SCENARIO_STARTER_MODES,
  SIMULATION_SURFACES,
  SIMULATION_TEST_SIDES,
  SIMULATION_DATA_POINT_KINDS,
  SIMULATION_JUDGED_PRODUCT_KINDS,
  SIMULATION_NO_CHOICE_REASONS,
  SIMULATION_CLAIMED_OUTCOMES,
  SIMULATION_FAILURE_KINDS,
  SIMULATION_JUDGING_STATES,
  SIMULATION_COVERAGE_OUTCOMES,
  SIMULATION_SIGNAL_VERDICTS,
  SIMULATION_OUTCOMES,
  SIMULATION_RUN_VALIDITIES,
  SIMULATION_RECORD_OBSERVABILITIES,
  SIMULATION_ASK_TYPES,
  SIMULATION_JUDGING_STATUSES,
  SIMULATION_FAULT_CLASSES,
  SIMULATION_COVERAGE_FAILURE_TYPES,
  SIMULATION_LLM_VALIDATOR_STATUSES,
  SIMULATION_RUN_KINDS,
  SIMULATION_GATE_RUNS,
  SIMULATION_MCP_SETTINGS,
  SIMULATION_KEY_PLACEMENTS,
  SIMULATION_TEST_CREDENTIAL_KINDS,
  SIMULATION_INSTALL_PROBE_STATES,
  WORKFLOW_VERSION_STATUSES,
  WORKFLOW_VERSION_BASES,
  WORKFLOW_ATTENTION_REASONS,
  WORKFLOW_BROWSER_SETUPS,
  WORKFLOW_PRODUCT_STARTS,
  RECOMMENDATION_STAGES,
  RECOMMENDATION_WHAT_HAPPENED,
  RECOMMENDATION_CAUSES,
  RECOMMENDATION_STATUSES,
  JOURNEY_ALERT_ENTRY_SURFACES,
  JOURNEY_ALERT_REPLAY_STATES,
  JOURNEY_ALERT_REPLAY_REASONS,
  SDK_SETUP_DISCOVERY_STATUSES,
  SDK_SETUP_DISCOVERY_FAILURES,
  SDK_SETUP_SERVICE_KINDS,
  SDK_SETUP_SERVICE_RUNTIMES,
  SDK_SETUP_SDK_PACKAGES,
  SDK_SETUP_HOSTS_FROM,
  SDK_SETUP_ATTEMPT_MODES,
  SDK_SETUP_ATTEMPT_STATUSES,
  SDK_SETUP_ATTEMPT_FAILURES,
  SDK_SETUP_PR_STATES,
  CONNECTOR_CLIENTS,
  CONNECTOR_TOOL_METHODS,
  CONNECTOR_INSPECTION_OUTCOMES,
  CONNECTOR_INSPECTION_STATES,
} from '@agentrail/contracts';
import type {
  AttemptProducerRole,
  WorkflowAttemptState,
  WorkflowAttemptDiagnostic,
  PluginPerformanceRunState,
  PluginEnvironment,
  PluginPlatform,
  ConnectorClient,
  ConnectorToolMethod,
  ConnectorInspectionOutcome,
  ConnectorInspectionState,
  AgentReadinessCoverage,
  AgentReadinessScanEnding,
  AgentReadinessScanState,
  AgentReadinessScanTrigger,
  AgentReadinessSurfaceKind,
  ApiKeyPermission,
  AuditActorType,
  JourneyLinkRefusal,
  JourneyActorKind,
  JourneyActorBasis,
  JourneySourceKind,
  AgentToolClientClass,
  AgentToolOutcome,
  AgentToolSurface,
  JourneySurface,
  AuthenticationMode,
  AuthEventResult,
  AuthEventType,
  AuthSyncAction,
  AuthSyncInitiatorType,
  AuthSyncResourceType,
  AuthSyncStatus,
  BrandEntityKind,
  BrandAttribute,
  BrandFactStatus,
  BrandFactOrigin,
  BrandResearchConfidence,
  BrandResearchTrigger,
  BrandCaptureRequestState,
  BrandAttemptKind,
  BrandCaptureReader,
  BrandAttemptResult,
  ConnectedAppInterface,
  ConversationEventKind,
  FeedbackProjectStatus,
  FeedbackOutcome,
  FeedbackCategory,
  FeedbackSurface,
  IntegrationConnectionStatus,
  IntegrationProvider,
  FeedbackRoute,
  FeedbackProvenance,
  FeedbackRedactionKind,
  InvitationStatus,
  MembershipStatus,
  OnboardingStep,
  OrganizationRole,
  OrganizationStatus,
  SimulationArtifactKind,
  SimulationCadence,
  SimulationRunEnding,
  SimulationRunState,
  SimulationStage,
  UserStatus,
  UserTourStatus,
  ScenarioKind,
  ScenarioStarterMode,
  SimulationSurface,
  SimulationTestSide,
  SimulationDataPointKind,
  SimulationJudgedProductKind,
  SimulationNoChoiceReason,
  SimulationClaimedOutcome,
  SimulationFailureKind,
  SimulationJudgingState,
  SimulationCoverageOutcome,
  SimulationSignalVerdict,
  SimulationOutcome,
  SimulationRunValidity,
  SimulationRecordObservability,
  SimulationAskType,
  SimulationJudgingStatus,
  SimulationFaultClass,
  SimulationCoverageFailureType,
  SimulationLlmValidatorStatus,
  SimulationRunKind,
  SimulationGateRun,
  SimulationMcpSetting,
  SimulationKeyPlacement,
  SimulationTestCredentialKind,
  SimulationInstallProbeState,
  WorkflowVersionStatus,
  WorkflowVersionBasis,
  WorkflowAttentionReason,
  WorkflowBrowserSetup,
  WorkflowProductStart,
  RecommendationStage,
  RecommendationWhatHappened,
  RecommendationCause,
  RecommendationStatus,
  JourneyAlertEntrySurface,
  JourneyAlertReplayState,
  JourneyAlertReplayReason,
  JourneyAlertStopState,
  SdkSetupDiscoveryStatus,
  SdkSetupDiscoveryFailure,
  SdkSetupServiceKind,
  SdkSetupServiceRuntime,
  SdkSetupSdkPackage,
  SdkSetupHostsFrom,
  SdkSetupAttemptMode,
  SdkSetupAttemptStatus,
  SdkSetupAttemptFailure,
  SdkSetupPrState,
} from '@agentrail/db';

import { LINK_REFUSALS } from '../src/ports/linking-engine.js';

/**
 * `agentrail/packages/db` may not import `agentrail/packages/contracts`, so the generated enum
 * unions and the canonical contract values are declared independently. This is
 * the only layer allowed to see both, so parity is proven here.
 *
 * `Exact<A, B>` resolves to `true` only when the two unions have identical
 * members. A migration that adds, removes, or renames an enum value without
 * the matching contract change fails to compile, not at runtime.
 *
 * This file is enforced by `typecheck` alone and has no runtime test, so
 * `vitest.config.ts` leaves it out: Vitest transpiles without type checking,
 * so `vitest run` would pass even against drifted unions. CI proves it because the affected graph
 * runs `typecheck` alongside `test`. Verified by drifting USER_STATUSES: tsc
 * fails with TS2345.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Every property must be `true`. If a generated union and its contract values
 * diverge, `Exact` resolves to `false`, the literal `true` no longer satisfies
 * it, and the compiler names the offending key.
 *
 * Exported only so the unused-variable rule leaves it alone: the check is the
 * `satisfies` clause, and nothing reads the value.
 */
export const ENUM_PARITY = {
  attempt_producer_role: true,
  workflow_attempt_state: true,
  workflow_attempt_diagnostic: true,
  plugin_performance_run_state: true,
  plugin_environment: true,
  plugin_platform: true,
  connector_client: true,
  connector_tool_method: true,
  user_status: true,
  user_tour_status: true,
  organization_status: true,
  organization_role: true,
  membership_status: true,
  invitation_status: true,
  audit_actor_type: true,
  authentication_mode: true,
  auth_sync_status: true,
  auth_sync_action: true,
  auth_sync_initiator_type: true,
  auth_sync_resource_type: true,
  auth_event_type: true,
  auth_event_result: true,
  simulation_run_state: true,
  simulation_run_ending: true,
  simulation_stage: true,
  simulation_artifact_kind: true,
  simulation_cadence: true,
  onboarding_step: true,
  connected_app_interface: true,
  agent_readiness_scan_state: true,
  agent_readiness_scan_ending: true,
  agent_readiness_scan_trigger: true,
  agent_readiness_coverage: true,
  agent_readiness_surface_kind: true,
  journey_link_refusal: true,
  journey_source_kind: true,
  agent_tool_surface: true,
  agent_tool_client_class: true,
  agent_tool_outcome: true,
  journey_surface: true,
  journey_actor_kind: true,
  journey_actor_basis: true,
  feedback_project_status: true,
  feedback_outcome: true,
  feedback_category: true,
  feedback_surface: true,
  feedback_route: true,
  feedback_provenance: true,
  feedback_redaction_kind: true,
  conversation_event_kind: true,
  integration_provider: true,
  integration_connection_status: true,
  brand_entity_kind: true,
  brand_attribute: true,
  brand_fact_status: true,
  brand_fact_origin: true,
  brand_research_confidence: true,
  brand_research_trigger: true,
  brand_capture_request_state: true,
  brand_capture_reader: true,
  brand_attempt_kind: true,
  brand_attempt_result: true,
  scenario_kind: true,
  simulation_surface: true,
  simulation_data_point_kind: true,
  simulation_judged_product_kind: true,
  simulation_no_choice_reason: true,
  simulation_claimed_outcome: true,
  simulation_failure_kind: true,
  simulation_judging_state: true,
  simulation_coverage_outcome: true,
  simulation_signal_verdict: true,
  simulation_outcome: true,
  simulation_run_validity: true,
  simulation_record_observability: true,
  simulation_ask_type: true,
  simulation_judging_status: true,
  simulation_fault_class: true,
  simulation_coverage_failure_type: true,
  simulation_llm_validator_status: true,
  simulation_run_kind: true,
  simulation_gate_run: true,
  simulation_mcp_setting: true,
  simulation_key_placement: true,
  simulation_test_credential_kind: true,
  simulation_install_probe_state: true,
  workflow_version_status: true,
  workflow_version_basis: true,
  workflow_attention_reason: true,
  workflow_browser_setup: true,
  workflow_product_start: true,
  recommendation_stage: true,
  recommendation_what_happened: true,
  recommendation_cause: true,
  recommendation_status: true,
  simulation_test_side: true,
  connector_inspection_state: true,
  connector_inspection_outcome: true,
  journey_alert_entry_surface: true,
  journey_alert_replay_state: true,
  journey_alert_replay_reason: true,
  journey_alert_stop_state: true,
  sdk_setup_discovery_status: true,
  sdk_setup_discovery_failure: true,
  sdk_setup_service_kind: true,
  sdk_setup_service_runtime: true,
  sdk_setup_sdk_package: true,
  sdk_setup_hosts_from: true,
  sdk_setup_attempt_mode: true,
  sdk_setup_attempt_status: true,
  sdk_setup_attempt_failure: true,
  sdk_setup_pr_state: true,
  api_key_permission: true,
  scenario_starter_mode: true,
} satisfies {
  attempt_producer_role: Exact<
    AttemptProducerRole,
    (typeof ATTEMPT_PRODUCER_ROLES)[number]
  >;
  workflow_attempt_state: Exact<
    WorkflowAttemptState,
    (typeof WORKFLOW_ATTEMPT_STATES)[number]
  >;
  workflow_attempt_diagnostic: Exact<
    WorkflowAttemptDiagnostic,
    (typeof WORKFLOW_ATTEMPT_DIAGNOSTICS)[number]
  >;
  plugin_performance_run_state: Exact<
    PluginPerformanceRunState,
    (typeof PLUGIN_PERFORMANCE_RUN_STATES)[number]
  >;
  plugin_environment: Exact<
    PluginEnvironment,
    (typeof PLUGIN_ENVIRONMENTS)[number]
  >;
  plugin_platform: Exact<PluginPlatform, (typeof PLUGIN_PLATFORMS)[number]>;
  connector_client: Exact<ConnectorClient, (typeof CONNECTOR_CLIENTS)[number]>;
  connector_tool_method: Exact<
    ConnectorToolMethod,
    (typeof CONNECTOR_TOOL_METHODS)[number]
  >;
  user_status: Exact<UserStatus, (typeof USER_STATUSES)[number]>;
  user_tour_status: Exact<UserTourStatus, (typeof USER_TOUR_STATUSES)[number]>;
  organization_status: Exact<
    OrganizationStatus,
    (typeof ORGANIZATION_STATUSES)[number]
  >;
  organization_role: Exact<
    OrganizationRole,
    (typeof ORGANIZATION_ROLES)[number]
  >;
  membership_status: Exact<
    MembershipStatus,
    (typeof MEMBERSHIP_STATUSES)[number]
  >;
  invitation_status: Exact<
    InvitationStatus,
    (typeof INTERNAL_INVITATION_STATUSES)[number]
  >;
  audit_actor_type: Exact<AuditActorType, (typeof AUDIT_ACTOR_TYPES)[number]>;
  authentication_mode: Exact<
    AuthenticationMode,
    (typeof AUTHENTICATION_MODES)[number]
  >;
  auth_sync_status: Exact<AuthSyncStatus, (typeof AUTH_SYNC_STATUSES)[number]>;
  auth_sync_action: Exact<AuthSyncAction, (typeof AUTH_SYNC_ACTIONS)[number]>;
  auth_sync_initiator_type: Exact<
    AuthSyncInitiatorType,
    (typeof AUTH_SYNC_INITIATORS)[number]
  >;
  auth_sync_resource_type: Exact<
    AuthSyncResourceType,
    (typeof AUTH_SYNC_RESOURCES)[number]
  >;
  auth_event_type: Exact<AuthEventType, (typeof AUTH_EVENT_TYPES)[number]>;
  auth_event_result: Exact<
    AuthEventResult,
    (typeof AUTH_EVENT_RESULTS)[number]
  >;
  simulation_run_state: Exact<
    SimulationRunState,
    (typeof SIMULATION_RUN_STATES)[number]
  >;
  simulation_run_ending: Exact<
    SimulationRunEnding,
    (typeof SIMULATION_RUN_ENDINGS)[number]
  >;
  simulation_stage: Exact<SimulationStage, (typeof SIMULATION_STAGES)[number]>;
  simulation_artifact_kind: Exact<
    SimulationArtifactKind,
    (typeof SIMULATION_ARTIFACT_KINDS)[number]
  >;
  simulation_cadence: Exact<
    SimulationCadence,
    (typeof SIMULATION_CADENCES)[number]
  >;
  onboarding_step: Exact<OnboardingStep, (typeof ONBOARDING_STEPS)[number]>;
  connected_app_interface: Exact<
    ConnectedAppInterface,
    (typeof CONNECTED_APP_INTERFACES)[number]
  >;
  agent_readiness_scan_state: Exact<
    AgentReadinessScanState,
    (typeof AGENT_READINESS_SCAN_STATES)[number]
  >;
  agent_readiness_scan_ending: Exact<
    AgentReadinessScanEnding,
    (typeof AGENT_READINESS_SCAN_ENDINGS)[number]
  >;
  agent_readiness_scan_trigger: Exact<
    AgentReadinessScanTrigger,
    (typeof AGENT_READINESS_SCAN_TRIGGERS)[number]
  >;
  agent_readiness_coverage: Exact<
    AgentReadinessCoverage,
    (typeof AGENT_READINESS_COVERAGES)[number]
  >;
  agent_readiness_surface_kind: Exact<
    AgentReadinessSurfaceKind,
    (typeof AGENT_READINESS_SURFACE_KINDS)[number]
  >;
  journey_link_refusal: Exact<
    JourneyLinkRefusal,
    (typeof LINK_REFUSALS)[number]
  >;
  journey_source_kind: Exact<
    JourneySourceKind,
    (typeof JOURNEY_SOURCE_KINDS)[number]
  >;
  agent_tool_surface: Exact<
    AgentToolSurface,
    (typeof AGENT_TOOL_SURFACES)[number]
  >;
  agent_tool_client_class: Exact<
    AgentToolClientClass,
    (typeof AGENT_TOOL_CLIENT_CLASSES)[number]
  >;
  agent_tool_outcome: Exact<
    AgentToolOutcome,
    (typeof AGENT_TOOL_OUTCOMES)[number]
  >;
  journey_surface: Exact<JourneySurface, (typeof JOURNEY_SURFACES)[number]>;
  journey_actor_kind: Exact<
    JourneyActorKind,
    (typeof JOURNEY_ACTOR_KINDS)[number]
  >;
  journey_actor_basis: Exact<
    JourneyActorBasis,
    (typeof JOURNEY_ACTOR_BASES)[number]
  >;
  feedback_project_status: Exact<
    FeedbackProjectStatus,
    (typeof FEEDBACK_PROJECT_STATUSES)[number]
  >;
  feedback_outcome: Exact<FeedbackOutcome, (typeof FEEDBACK_OUTCOMES)[number]>;
  feedback_category: Exact<
    FeedbackCategory,
    (typeof FEEDBACK_CATEGORIES)[number]
  >;
  feedback_surface: Exact<FeedbackSurface, (typeof FEEDBACK_SURFACES)[number]>;
  feedback_route: Exact<FeedbackRoute, (typeof FEEDBACK_ROUTES)[number]>;
  feedback_provenance: Exact<
    FeedbackProvenance,
    (typeof FEEDBACK_PROVENANCES)[number]
  >;
  feedback_redaction_kind: Exact<
    FeedbackRedactionKind,
    (typeof FEEDBACK_REDACTION_KINDS)[number]
  >;
  conversation_event_kind: Exact<
    ConversationEventKind,
    (typeof CONVERSATION_EVENT_KINDS)[number]
  >;
  integration_provider: Exact<
    IntegrationProvider,
    (typeof INTEGRATION_PROVIDERS)[number]
  >;
  integration_connection_status: Exact<
    IntegrationConnectionStatus,
    (typeof INTEGRATION_CONNECTION_STATUSES)[number]
  >;
  brand_entity_kind: Exact<
    BrandEntityKind,
    (typeof BRAND_ENTITY_KINDS)[number]
  >;
  brand_attribute: Exact<BrandAttribute, (typeof BRAND_ATTRIBUTES)[number]>;
  brand_fact_status: Exact<
    BrandFactStatus,
    (typeof BRAND_FACT_STATUSES)[number]
  >;
  brand_fact_origin: Exact<
    BrandFactOrigin,
    (typeof BRAND_FACT_ORIGINS)[number]
  >;
  brand_research_confidence: Exact<
    BrandResearchConfidence,
    (typeof BRAND_RESEARCH_CONFIDENCES)[number]
  >;
  brand_research_trigger: Exact<
    BrandResearchTrigger,
    (typeof BRAND_RESEARCH_TRIGGERS)[number]
  >;
  brand_capture_request_state: Exact<
    BrandCaptureRequestState,
    (typeof BRAND_CAPTURE_REQUEST_STATES)[number]
  >;
  brand_capture_reader: Exact<
    BrandCaptureReader,
    (typeof BRAND_CAPTURE_READERS)[number]
  >;
  brand_attempt_kind: Exact<
    BrandAttemptKind,
    (typeof BRAND_ATTEMPT_KINDS)[number]
  >;
  brand_attempt_result: Exact<
    BrandAttemptResult,
    (typeof BRAND_ATTEMPT_RESULTS)[number]
  >;
  scenario_kind: Exact<ScenarioKind, (typeof SCENARIO_KINDS)[number]>;
  simulation_surface: Exact<
    SimulationSurface,
    (typeof SIMULATION_SURFACES)[number]
  >;
  simulation_data_point_kind: Exact<
    SimulationDataPointKind,
    (typeof SIMULATION_DATA_POINT_KINDS)[number]
  >;
  simulation_judged_product_kind: Exact<
    SimulationJudgedProductKind,
    (typeof SIMULATION_JUDGED_PRODUCT_KINDS)[number]
  >;
  simulation_no_choice_reason: Exact<
    SimulationNoChoiceReason,
    (typeof SIMULATION_NO_CHOICE_REASONS)[number]
  >;
  simulation_claimed_outcome: Exact<
    SimulationClaimedOutcome,
    (typeof SIMULATION_CLAIMED_OUTCOMES)[number]
  >;
  simulation_failure_kind: Exact<
    SimulationFailureKind,
    (typeof SIMULATION_FAILURE_KINDS)[number]
  >;
  simulation_judging_state: Exact<
    SimulationJudgingState,
    (typeof SIMULATION_JUDGING_STATES)[number]
  >;
  simulation_coverage_outcome: Exact<
    SimulationCoverageOutcome,
    (typeof SIMULATION_COVERAGE_OUTCOMES)[number]
  >;
  simulation_signal_verdict: Exact<
    SimulationSignalVerdict,
    (typeof SIMULATION_SIGNAL_VERDICTS)[number]
  >;
  simulation_outcome: Exact<
    SimulationOutcome,
    (typeof SIMULATION_OUTCOMES)[number]
  >;
  simulation_run_validity: Exact<
    SimulationRunValidity,
    (typeof SIMULATION_RUN_VALIDITIES)[number]
  >;
  simulation_record_observability: Exact<
    SimulationRecordObservability,
    (typeof SIMULATION_RECORD_OBSERVABILITIES)[number]
  >;
  simulation_ask_type: Exact<
    SimulationAskType,
    (typeof SIMULATION_ASK_TYPES)[number]
  >;
  simulation_judging_status: Exact<
    SimulationJudgingStatus,
    (typeof SIMULATION_JUDGING_STATUSES)[number]
  >;
  simulation_fault_class: Exact<
    SimulationFaultClass,
    (typeof SIMULATION_FAULT_CLASSES)[number]
  >;
  simulation_coverage_failure_type: Exact<
    SimulationCoverageFailureType,
    (typeof SIMULATION_COVERAGE_FAILURE_TYPES)[number]
  >;
  simulation_llm_validator_status: Exact<
    SimulationLlmValidatorStatus,
    (typeof SIMULATION_LLM_VALIDATOR_STATUSES)[number]
  >;
  simulation_run_kind: Exact<
    SimulationRunKind,
    (typeof SIMULATION_RUN_KINDS)[number]
  >;
  simulation_gate_run: Exact<
    SimulationGateRun,
    (typeof SIMULATION_GATE_RUNS)[number]
  >;
  simulation_mcp_setting: Exact<
    SimulationMcpSetting,
    (typeof SIMULATION_MCP_SETTINGS)[number]
  >;
  simulation_key_placement: Exact<
    SimulationKeyPlacement,
    (typeof SIMULATION_KEY_PLACEMENTS)[number]
  >;
  simulation_test_credential_kind: Exact<
    SimulationTestCredentialKind,
    (typeof SIMULATION_TEST_CREDENTIAL_KINDS)[number]
  >;
  simulation_install_probe_state: Exact<
    SimulationInstallProbeState,
    (typeof SIMULATION_INSTALL_PROBE_STATES)[number]
  >;
  workflow_version_status: Exact<
    WorkflowVersionStatus,
    (typeof WORKFLOW_VERSION_STATUSES)[number]
  >;
  workflow_version_basis: Exact<
    WorkflowVersionBasis,
    (typeof WORKFLOW_VERSION_BASES)[number]
  >;
  workflow_attention_reason: Exact<
    WorkflowAttentionReason,
    (typeof WORKFLOW_ATTENTION_REASONS)[number]
  >;
  workflow_browser_setup: Exact<
    WorkflowBrowserSetup,
    (typeof WORKFLOW_BROWSER_SETUPS)[number]
  >;
  workflow_product_start: Exact<
    WorkflowProductStart,
    (typeof WORKFLOW_PRODUCT_STARTS)[number]
  >;
  recommendation_stage: Exact<
    RecommendationStage,
    (typeof RECOMMENDATION_STAGES)[number]
  >;
  recommendation_what_happened: Exact<
    RecommendationWhatHappened,
    (typeof RECOMMENDATION_WHAT_HAPPENED)[number]
  >;
  recommendation_cause: Exact<
    RecommendationCause,
    (typeof RECOMMENDATION_CAUSES)[number]
  >;
  recommendation_status: Exact<
    RecommendationStatus,
    (typeof RECOMMENDATION_STATUSES)[number]
  >;
  simulation_test_side: Exact<
    SimulationTestSide,
    (typeof SIMULATION_TEST_SIDES)[number]
  >;
  connector_inspection_state: Exact<
    ConnectorInspectionState,
    (typeof CONNECTOR_INSPECTION_STATES)[number]
  >;
  connector_inspection_outcome: Exact<
    ConnectorInspectionOutcome,
    (typeof CONNECTOR_INSPECTION_OUTCOMES)[number]
  >;
  journey_alert_stop_state: Exact<
    JourneyAlertStopState,
    (typeof JOURNEY_ALERT_STOP_STATES)[number]
  >;
  journey_alert_entry_surface: Exact<
    JourneyAlertEntrySurface,
    (typeof JOURNEY_ALERT_ENTRY_SURFACES)[number]
  >;
  journey_alert_replay_state: Exact<
    JourneyAlertReplayState,
    (typeof JOURNEY_ALERT_REPLAY_STATES)[number]
  >;
  journey_alert_replay_reason: Exact<
    JourneyAlertReplayReason,
    (typeof JOURNEY_ALERT_REPLAY_REASONS)[number]
  >;
  sdk_setup_discovery_status: Exact<
    SdkSetupDiscoveryStatus,
    (typeof SDK_SETUP_DISCOVERY_STATUSES)[number]
  >;
  sdk_setup_discovery_failure: Exact<
    SdkSetupDiscoveryFailure,
    (typeof SDK_SETUP_DISCOVERY_FAILURES)[number]
  >;
  sdk_setup_service_kind: Exact<
    SdkSetupServiceKind,
    (typeof SDK_SETUP_SERVICE_KINDS)[number]
  >;
  sdk_setup_service_runtime: Exact<
    SdkSetupServiceRuntime,
    (typeof SDK_SETUP_SERVICE_RUNTIMES)[number]
  >;
  sdk_setup_sdk_package: Exact<
    SdkSetupSdkPackage,
    (typeof SDK_SETUP_SDK_PACKAGES)[number]
  >;
  sdk_setup_hosts_from: Exact<
    SdkSetupHostsFrom,
    (typeof SDK_SETUP_HOSTS_FROM)[number]
  >;
  sdk_setup_attempt_mode: Exact<
    SdkSetupAttemptMode,
    (typeof SDK_SETUP_ATTEMPT_MODES)[number]
  >;
  sdk_setup_attempt_status: Exact<
    SdkSetupAttemptStatus,
    (typeof SDK_SETUP_ATTEMPT_STATUSES)[number]
  >;
  sdk_setup_attempt_failure: Exact<
    SdkSetupAttemptFailure,
    (typeof SDK_SETUP_ATTEMPT_FAILURES)[number]
  >;
  sdk_setup_pr_state: Exact<
    SdkSetupPrState,
    (typeof SDK_SETUP_PR_STATES)[number]
  >;
  api_key_permission: Exact<
    ApiKeyPermission,
    (typeof API_KEY_PERMISSIONS)[number]
  >;
  scenario_starter_mode: Exact<
    ScenarioStarterMode,
    (typeof SCENARIO_STARTER_MODES)[number]
  >;
};
