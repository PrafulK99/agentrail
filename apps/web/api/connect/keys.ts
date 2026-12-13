export const connectKeys = {
  all: ['connect'] as const,
  request: (userId: string | undefined, uid: string) =>
    [...connectKeys.all, 'request', userId, uid] as const,
};
