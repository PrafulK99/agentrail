import type { WorkspaceKeyScope } from '../workspace-scope';

export const executionQuotaKeys = {
  // The quota belongs to the organization, so every workspace in it reads the
  // same one; the user and organization keep one context's answer from
  // appearing under another after a switch.
  all: ({ userId, orgId }: Pick<WorkspaceKeyScope, 'userId' | 'orgId'>) =>
    ['execution-quota', userId, orgId] as const,
};
