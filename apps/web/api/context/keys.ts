export const contextKeys = {
  identity: ['identity'] as const,
  current: ['context'] as const,
  organizations: ['organizations'] as const,
  identityFor: (userId: string | undefined) =>
    [...contextKeys.identity, userId] as const,
  currentFor: (
    userId: string | undefined,
    organizationId: string | null | undefined,
  ) => [...contextKeys.current, userId, organizationId] as const,
  organizationsFor: (userId: string | undefined) =>
    [...contextKeys.organizations, userId] as const,
};
