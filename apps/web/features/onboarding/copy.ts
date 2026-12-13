export const onboardingCopy = {
  step: 'Step 1 of 2',
  title: 'Set up your workspace',
  subtitle: 'How Agentrail recognises your company in agent answers.',
  website: 'Company website',
  websitePlaceholder: 'company.example.com',
  create: 'Create workspace',
  preview: {
    workspaceFallback: 'Your workspace',
    companyFallback: 'your company',
    questions: (company: string) =>
      [
        `What changed in ${company}’s agent readiness this week?`,
        'Why did the last agent run fail?',
        `Where do agents pick a competitor over ${company}?`,
        'Draft a fix for our weakest topic',
      ] as const,
  },
  websiteInvalid: 'Enter a valid website URL',
  invitation: 'View invitations',
  noAccess: 'No organization is available',
  noAccessDescription:
    'Use an invitation from your email to join an organization. You cannot create another organization with this account.',
} as const;
