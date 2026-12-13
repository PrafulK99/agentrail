export const accessCopy = {
  title: 'Enter your invite code',
  description:
    'Agentrail is invite-only for now. Enter the code we or a colleague shared with you.',
  code: 'Invite code',
  codePlaceholder: 'K7QM-3XRF',
  enterCode: 'Enter your invite code.',
  continue: 'Continue',
  checking: 'Checking…',
  noCode: 'No code yet? Ask us for one, and we will email you when you are in.',
  request: 'Request an invite',
  requesting: 'Requesting…',
  requested: (date: string) =>
    `You asked for an invite on ${date}. We will email you when you are in.`,
  invitations: (count: number) =>
    count === 1
      ? 'You have an invitation to join a team'
      : `You have ${String(count)} invitations to join a team`,
} as const;
