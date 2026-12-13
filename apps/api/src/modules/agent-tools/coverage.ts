/**
 * Why a public operation has no agent tool. `planned` is approved for agents
 * and waits for its pull request; `excluded` is a standing decision.
 */
export interface OperationDecision {
  readonly kind: 'planned' | 'excluded';
  readonly reason: string;
}

const binaryContent: OperationDecision = {
  kind: 'planned',
  reason:
    'Binary or streamed content; how a tool returns it is decided with the MCP server.',
};
export const destructive: OperationDecision = {
  kind: 'excluded',
  reason: `Deletes and removals are blocked for agents.`,
};
export const tenantAdministration: OperationDecision = {
  kind: 'excluded',
  reason: `Organization, membership, invitation and workspace administration is blocked for agents.`,
};
export const humanSession: OperationDecision = {
  kind: 'excluded',
  reason:
    'Account and session flows stay with the signed-in person; a connection is bound to one organization.',
};
const passwordSignIn: OperationDecision = {
  kind: 'excluded',
  reason:
    "A person's own email-and-password sign-in and the one-time links mailed to them; an agent signs in through the MCP sign-in server instead.",
};
const alertTriage: OperationDecision = {
  kind: 'excluded',
  reason:
    'Resolving, reopening, muting and unmuting workspace alerts require a human session.',
};
const feedbackProjectSetup: OperationDecision = {
  kind: 'excluded',
  reason: `Feedback project setup stays in the web app: the agent tools for feedback list projects and read their reports and placements.`,
};
const feedbackPublicRead: OperationDecision = {
  kind: 'excluded',
  reason: `Read with no credential by agents using a customer's product, on the feedback hostname; not an Agentrail operation.`,
};
const askAgentrailChat: OperationDecision = {
  kind: 'excluded',
  reason:
    "Ask Agentrail's own chat routes; an agent uses the catalog's tools directly.",
};
const brandVaultLater: OperationDecision = {
  kind: 'planned',
  reason:
    "The Brand Vault page's sources, research, an Admin's added and edited facts, and a competitor's corrected website; their agent tools come after this version.",
};
const recommendationMute: OperationDecision = {
  kind: 'excluded',
  reason:
    'Muting is a person setting a recommendation aside; agents read recommendations and do not change their status.',
};
const recommendationTest: OperationDecision = {
  kind: 'excluded',
  reason:
    'Recheck spends model runs and requires a human session. Agents read the results.',
};
const authenticationDiscovery: OperationDecision = {
  kind: 'excluded',
  reason:
    'Read by an agent before it has a token, over plain HTTP; not a product operation.',
};

const sdkSetupPage: OperationDecision = {
  kind: 'excluded',
  reason: `Choosing repositories and reviewing an SDK setup plan is done by an Admin in their own session on the setup page; agents get only the two sdk tools, which read one repository's frozen plan and report a local run, and never list repositories.`,
};

const apiKeyManagement: OperationDecision = {
  kind: 'excluded',
  reason: `Creates, lists or revokes Customer API keys, whose secret is a credential; only an Admin signed in as a person manages them, never an agent or connected app.`,
};
const customerApi: OperationDecision = {
  kind: 'excluded',
  reason: `A Customer API route, reached by a workspace API key alone and refused to every agent and connected-app token; agents reach the same workflows, scenarios and runs through the catalog's own tools.`,
};

/**
 * Every public operation in agentrail/apps/api/openapi.json that no tool covers, with
 * the decision. A test fails when an operation has neither a tool nor a
 * decision, so a new route is exposed or excluded on purpose.
 */
export const operationsWithoutTools: Readonly<
  Record<string, OperationDecision>
> = {
  listApiKeys: apiKeyManagement,
  createApiKey: apiKeyManagement,
  revokeApiKey: apiKeyManagement,
  customerGetWorkspace: customerApi,
  customerListModels: customerApi,
  customerListStarterRepositories: customerApi,
  customerCreateTopic: customerApi,
  customerListWorkflows: customerApi,
  customerCreateWorkflow: customerApi,
  customerGetWorkflow: customerApi,
  customerListScenarios: customerApi,
  customerCreateScenario: customerApi,
  customerBulkCreateScenarios: customerApi,
  customerArchiveScenarios: customerApi,
  customerGetScenario: customerApi,
  customerUpdateScenario: customerApi,
  customerDeleteScenario: customerApi,
  customerLaunchExecution: customerApi,
  customerListExecutions: customerApi,
  customerGetExecution: customerApi,
  customerGetExecutionResult: customerApi,
  customerGetExecutionLogs: customerApi,
  // The new Brand Vault's agent tools come later. brand_get_vault covers reads.
  listBrandVaultFactSources: brandVaultLater,
  getBrandVaultResearch: brandVaultLater,
  createBrandVaultFact: brandVaultLater,
  editBrandVaultFact: brandVaultLater,
  changeBrandVaultCompetitorDomain: brandVaultLater,
  requestBrandVaultResearch: brandVaultLater,

  getSettingsOverview: {
    kind: 'excluded',
    reason:
      'Org-wide setup counts for the Settings Overview and workspace banners. Requires a human Admin session.',
  },
  getRecommendationsBadge: {
    kind: 'excluded',
    reason:
      'The web app uses this count for its sidebar badge. Agents read the visible recommendations through simulations_list_recommendations.',
  },

  // Excluded: a person mutes, agents read.
  muteRecommendation: recommendationMute,
  unmuteRecommendation: recommendationMute,
  recheckRecommendation: recommendationTest,

  // Planned: binary or streamed content.
  getSimulationRunStderr: binaryContent,
  getSimulationRunSessionFile: binaryContent,
  getSimulationRunBrowserFile: binaryContent,
  downloadAgentReadinessSkill: binaryContent,

  // Excluded.
  listConversations: askAgentrailChat,
  startConversation: askAgentrailChat,
  askInConversation: askAgentrailChat,
  listConversationEvents: askAgentrailChat,
  decideConversationCard: askAgentrailChat,
  stopConversationAnswer: askAgentrailChat,
  rateConversationAnswer: askAgentrailChat,
  deleteConversation: askAgentrailChat,
  createConversationRealtimeToken: askAgentrailChat,
  deleteWorkspace: destructive,
  deleteBrandVaultFact: destructive,
  deleteTopic: destructive,
  // Members may delete/archive scenarios in the app. Agent tools exclude deletions.
  deleteScenario: destructive,
  archiveScenarios: destructive,
  deleteTag: destructive,
  deleteFeedbackProject: destructive,
  removeFeedbackPlacement: destructive,
  removeMembership: destructive,
  revokeInvitation: destructive,
  leaveOrganization: destructive,
  createOrganization: tenantAdministration,
  updateOrganization: tenantAdministration,
  createWorkspace: tenantAdministration,
  updateWorkspace: tenantAdministration,
  listMemberships: tenantAdministration,
  listOrganizationPeople: tenantAdministration,
  updateMembership: tenantAdministration,
  listInvitations: tenantAdministration,
  getInvitationLink: {
    kind: 'excluded',
    reason:
      'Returns a private invitation acceptance link. Only a human organization Admin can retrieve it.',
  },
  // Integrations are organization administration.
  listIntegrationConnections: tenantAdministration,
  createIntegrationConnectLink: tenantAdministration,
  completeIntegrationConnection: tenantAdministration,
  disconnectIntegrationConnection: tenantAdministration,
  listSlackAlertChannels: tenantAdministration,
  setSlackAlertChannel: tenantAdministration,
  clearSlackAlertChannel: tenantAdministration,
  createInvitation: tenantAdministration,
  resendInvitation: tenantAdministration,
  getAuthSyncOperation: tenantAdministration,
  getAgentAccess: tenantAdministration,
  setAgentAccess: tenantAdministration,
  listConnectedApps: humanSession,
  disconnectConnectedApp: humanSession,
  // Approving an MCP host or the CLI: only the person themself.
  getConnectRequest: humanSession,
  approveConnectRequest: humanSession,
  denyConnectRequest: humanSession,
  getAgentSetup: {
    kind: 'excluded',
    reason:
      "The web app's instructions for connecting an agent; an agent already holds the MCP server URL it connected with.",
  },
  bootstrapIdentity: humanSession,
  localSignUp: passwordSignIn,
  localLogIn: passwordSignIn,
  localRefreshSession: passwordSignIn,
  localLogOut: passwordSignIn,
  localVerifyEmail: passwordSignIn,
  localResendVerification: passwordSignIn,
  localRequestPasswordReset: passwordSignIn,
  localConfirmPasswordReset: passwordSignIn,
  listTourProgress: humanSession,
  saveTourProgress: humanSession,
  replayTourProgress: humanSession,
  getProductTourContext: humanSession,
  getProductTourWorkflowTracking: humanSession,
  getProductTourWorkflowPerformance: humanSession,
  getProductTourAttemptNamespaces: humanSession,
  getProductTourFactSources: humanSession,
  getProductTourSimulationSettings: humanSession,
  getProductTourAnalyticsRuns: humanSession,
  getProductTourExecutionComparison: humanSession,
  getProductTourAlertStop: humanSession,
  getProductTourAlertStopJourneys: humanSession,
  getProductTourPluginUsage: humanSession,
  getProductTourPluginTools: humanSession,
  getProductTourRecommendationDetail: humanSession,
  getProductTourWorkflowDetail: humanSession,
  getProductTourExecution: humanSession,
  getProductTourExecutionAttempts: humanSession,
  getProductTourExecutionJourney: humanSession,
  getProductTourExecutionLogs: humanSession,
  getProductTourExecutionResults: humanSession,
  getProductTourExecutionDiff: humanSession,
  getProductTourExecutionNetwork: humanSession,
  getProductTourExecutionRepositories: humanSession,
  getProductTourPluginDetail: humanSession,
  getProductTourPluginInspections: humanSession,
  getProductTourPluginPerformance: humanSession,
  getProductTourStarterRepositories: humanSession,
  getProductTourTestCredentials: humanSession,
  getProductTourRunAccess: humanSession,
  getProductTourOnboarding: humanSession,
  getProductTourConversations: humanSession,
  getProductTourJourneys: humanSession,
  getProductTourJourneySummary: humanSession,
  getProductTourJourneyInspection: humanSession,
  getProductTourJourneyAttempts: humanSession,
  getProductTourJourneySteps: humanSession,
  getProductTourJourneySources: humanSession,
  getProductTourAgentToolSummary: humanSession,
  getProductTourRecommendations: humanSession,
  getProductTourWorkflows: humanSession,
  getProductTourWorkflowOptions: humanSession,
  getProductTourScenarios: humanSession,
  getProductTourScenarioOptions: humanSession,
  getProductTourAnalyticsContext: humanSession,
  getProductTourAnalyticsReport: humanSession,
  getProductTourAnalyticsReasons: humanSession,
  getProductTourEfficiency: humanSession,
  getProductTourPlaces: humanSession,
  getProductTourTopics: humanSession,
  getProductTourTags: humanSession,
  getProductTourPrChecks: humanSession,
  getProductTourReadinessSettings: humanSession,
  getProductTourReadinessScans: humanSession,
  getProductTourReadinessScan: humanSession,
  getProductTourExecutions: humanSession,
  getProductTourExecutionSummary: humanSession,
  getProductTourExecutionAgentModels: humanSession,
  getProductTourAlerts: humanSession,
  getProductTourPlugins: humanSession,
  getProductTourFeedbackProjects: humanSession,
  getProductTourFeedbackPlacements: humanSession,
  getProductTourBrandVault: humanSession,
  getProductTourVaultResearch: humanSession,
  getProductTourGettingStarted: humanSession,
  getSdkSetupAvailability: {
    kind: 'excluded',
    reason:
      "The web app's own check for whether SDK setup appears; an agent learns the same from whether the two sdk tools are listed.",
  },
  getSdkSetupGithubAccess: sdkSetupPage,
  listSdkSetupRepositories: sdkSetupPage,
  getSdkSetupPlan: sdkSetupPage,
  addSdkSetupRepository: sdkSetupPage,
  scanSdkSetupRepository: sdkSetupPage,
  updateSdkSetupService: sdkSetupPage,
  removeSdkSetupRepository: destructive,
  startSdkSetupAttempts: {
    kind: 'excluded',
    reason: `Starting setup is an Admin's choice in their own session on the setup page: a Cloud start runs paid work against the organization's daily cap and opens pull requests, and a local start chooses the repositories agentrail setup apply may then read. No agent tool starts a run of either kind; the sdk tools only read a started local run's plan and report it.`,
  },
  getExecutionQuota: {
    kind: 'excluded',
    reason:
      'Organization quota is shown in the web app. The scenario launch tool reports when the organization has reached its quota.',
  },
  prepareOrganizationSwitch: humanSession,
  validateOrganizationSwitch: humanSession,
  listMyPendingInvitations: humanSession,
  acceptInvitation: humanSession,
  declineInvitation: humanSession,
  getOnboarding: {
    kind: 'excluded',
    reason: `Setup is the web app's first-run flow.`,
  },
  advanceOnboarding: {
    kind: 'excluded',
    reason: `Setup is the web app's first-run flow.`,
  },
  dismissOnboardingNotice: {
    kind: 'excluded',
    reason: `Setup is the web app's first-run flow.`,
  },
  closeGetStartedChecklist: {
    kind: 'excluded',
    reason: `Closing the Get started section is the web app's own control.`,
  },
  createFeedbackProject: feedbackProjectSetup,
  createFeedbackPlacement: feedbackProjectSetup,
  updateFeedbackProject: feedbackProjectSetup,
  setFeedbackProjectStatus: feedbackProjectSetup,
  listFeedbackSigningSecrets: {
    kind: 'excluded',
    reason: `Signing secrets are credentials; no feedback tool manages them.`,
  },
  createFeedbackSigningSecret: {
    kind: 'excluded',
    reason: `Returns a signing secret, a credential an agent must not receive.`,
  },
  revokeFeedbackSigningSecret: destructive,
  // An agent would carry a customer's test key
  // or password through its own context.
  listTestCredentials: {
    kind: 'excluded',
    reason:
      "Lists which product surfaces have a test credential; managed in Setup by an Admin, never by an agent, which would carry the customer's secret through its own context (runtime LLD R16).",
  },
  putTestCredential: {
    kind: 'excluded',
    reason:
      "Takes a product's test key or password, a credential an agent must not carry (runtime LLD R16).",
  },
  deleteTestCredential: destructive,
  listManualTestCredentials: {
    kind: 'excluded',
    reason:
      'Lists custom workspace API keys; managed in Run Access by an Admin, never by an agent, which must not handle customer secrets.',
  },
  createManualTestCredential: {
    kind: 'excluded',
    reason:
      "Stores an encrypted workspace API key; an agent must never carry a customer's secret through its context.",
  },
  updateManualTestCredential: {
    kind: 'excluded',
    reason:
      "Updates or rotates an encrypted workspace API key; an agent must never carry a customer's secret through its context.",
  },
  deleteManualTestCredential: destructive,
  listOrganizationProviderCredentials: {
    kind: 'excluded',
    reason:
      'Lists configured organization BYOK model provider keys; managed by an Admin in Organization Settings, never by an agent.',
  },
  putOrganizationProviderCredential: {
    kind: 'excluded',
    reason:
      "Stores an encrypted organization BYOK model provider API key; an agent must never carry a customer's secret through its context.",
  },
  deleteOrganizationProviderCredential: destructive,
  // Parent's decision: only a person can send an invitation
  // to Agentrail's address, so only a person says it was sent.
  startGettingIn: {
    kind: 'excluded',
    reason:
      "Says a person sent an invitation to Agentrail's address in the customer's product, or asks again after an error on Agentrail's side, from the Access page; only that person can send the invitation, so an agent never says it was sent.",
  },
  dismissSignUpAsk: {
    kind: 'excluded',
    reason:
      "Closes the web app's sign-up ask for the Admins looking at it; an agent sees no pop-over to close, and reads the same state through getAccess.",
  },
  listJourneySources: {
    kind: 'excluded',
    reason: `Journey sources are the credentials a workspace's components send events with; installing one is workspace administration, blocked for agents.`,
  },
  createJourneySource: {
    kind: 'excluded',
    reason:
      "Returns a journey source's secret and the workspace's hash key, credentials an agent must not receive.",
  },
  revokeJourneySource: destructive,
  setJourneySourcePayloadCapture: {
    kind: 'excluded',
    reason: `Decides whether a source's captured MCP and WebMCP payloads (customers' tool arguments and results) are kept: journey source administration, which only an Admin signed in as a person does, blocked for agents.`,
  },
  replaceJourneyHashKey: {
    kind: 'excluded',
    reason:
      "Returns the workspace's new hash key, a credential an agent must not receive, and cuts every component still on the old key off from the new.",
  },
  getJourneyAlertsBadge: {
    kind: 'excluded',
    reason:
      "Reads the signed-in member's own Alerts navigation badge; it is the web app's, not an agent's.",
  },
  markJourneyAlertsSeen: {
    kind: 'excluded',
    reason:
      "Clears the signed-in member's own Alerts badge when they open the page; it is the web app's, not an agent's.",
  },
  setJourneyAlertStopState: alertTriage,
  muteJourneyAlertStop: alertTriage,
  unmuteJourneyAlertStop: alertTriage,
  setJourneyAlertEmails: humanSession,
  getFeedbackProjectCard: feedbackPublicRead,
  getFeedbackReportSchema: feedbackPublicRead,
  getProtectedResourceMetadata: authenticationDiscovery,
  getAuthInstructions: authenticationDiscovery,
  listSimulationRepositories: {
    kind: 'excluded',
    reason:
      "The web app's repository filter choices; simulations_list_runs returns each run's repository and takes it as a filter.",
  },
  getWorkspace: {
    kind: 'excluded',
    reason:
      "Returns the workspace's ingestion key, a credential an agent must not receive; workspaces_list returns every other field.",
  },
  archiveWorkflow: destructive,
  createPlugin: {
    kind: 'excluded',
    reason:
      'Creates the workspace identity used to authorize plugin performance capture; kept with workspace Admin configuration.',
  },
  setPluginMcpSurface: {
    kind: 'excluded',
    reason:
      "Chooses which Brand Vault MCP server a plugin's submission check signs in to with a saved test account; kept with workspace Admin configuration.",
  },
  createPluginBinding: {
    kind: 'excluded',
    reason:
      'Authorizes an ingestion source to assert a plugin deployment and package identity; source permissions are workspace administration.',
  },
  listConnectorTools: {
    kind: 'excluded',
    reason:
      "A plugin's MCP calls and errors per tool, read on its plugin page, with no agent tool in this iteration.",
  },
  createAttemptNamespace: {
    kind: 'excluded',
    reason:
      'Authorizes workspace ingestion sources to claim authoritative operation milestones; source permissions are workspace administration.',
  },
  authorizeAttemptProducers: {
    kind: 'excluded',
    reason:
      'Adds authoritative ingestion-source permissions to an existing namespace; source permissions are workspace administration.',
  },
  saveWorkflowTracking: {
    kind: 'excluded',
    reason:
      'Configures which source-authorized evidence counts as production success for a workspace workflow; tracking configuration stays with workspace Admins.',
  },
  getSimulationRunWorkspace: {
    kind: 'excluded',
    reason:
      "A tarball of the run's repository for download; simulations_list_files and simulations_get_changes cover what an agent reads from it.",
  },
};
