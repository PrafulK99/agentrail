export const sdkCopy = {
  // Finish setup in Settings › Sources
  targets: {
    label: 'Where it runs',
    cloudflare: 'Cloudflare Workers',
    vercel: 'Vercel',
    browserTag: 'Script tag',
    browserNpm: 'Browser, npm',
    servers: 'Your servers',
  },
  numbered: (number: number, label: string) =>
    `${number.toLocaleString()} · ${label}`,
  install: 'Install',
  environment: 'Environment, from the edge source',
  serverEnvironment: 'Environment, from the server source',
  serverEndpoint: 'Collector endpoint',
  serverInstall: (sdk: string) => `Install, ${sdk}`,
  worker: 'Worker',
  middleware: 'Middleware',
  tag: 'In the <head> of every page, with your browser source’s key',
  start: 'Start once per page, with your browser source’s key',
  keyPlaceholder: 'YOUR_BROWSER_SOURCE_KEY',
  // Ask Coon
  askCoon: 'Ask Coon to raise the PR',
  comingSoon: 'Coming soon',
  checkingAvailability: 'Checking whether setup is available',
  availabilityFailed: "Couldn't check whether setup is available",
  inTour: 'Opens SDK setup outside the tour',
} as const;
