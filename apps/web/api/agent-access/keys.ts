export const agentAccessKeys = {
  all: ['agent-access'] as const,
  setup: (userId: string | undefined) =>
    [...agentAccessKeys.all, 'setup', userId] as const,
  access: (userId: string | undefined, orgId: string) =>
    [...agentAccessKeys.all, 'access', userId, orgId] as const,
  myConnections: (userId: string | undefined, orgId: string) =>
    [...agentAccessKeys.all, 'connections', userId, orgId] as const,
};
