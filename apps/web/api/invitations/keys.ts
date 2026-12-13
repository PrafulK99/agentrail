export const invitationKeys = {
  personal: ['personal-invitations'] as const,
  personalList: (userId: string | undefined) =>
    [...invitationKeys.personal, userId] as const,
};
