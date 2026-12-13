export const inviteCodeKeys = {
  all: ['invite-codes'] as const,
  request: (userId: string | undefined) =>
    [...inviteCodeKeys.all, 'request', userId] as const,
  mine: (userId: string | undefined) =>
    [...inviteCodeKeys.all, 'mine', userId] as const,
};
