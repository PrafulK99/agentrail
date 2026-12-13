export const foundationCopy = {
  app: { name: 'Agentrail', description: 'Agentrail web application.' },
  home: {
    description: 'Setup is in progress. Product screens are not available yet.',
  },
  theme: { useDark: 'Use dark theme', useLight: 'Use light theme' },
  viewport: {
    title: 'Use a larger screen',
    description:
      'Agentrail needs a window at least 1024 pixels wide. Expand your browser window or open Agentrail on a larger screen to continue.',
  },
  notFound: {
    title: 'Page not found',
    description:
      'This page does not exist. Return to the Agentrail home page to continue.',
  },
  routeError: {
    title: 'This page could not load',
    description:
      'Try loading the page again, or return to the Agentrail home page.',
  },
  globalError: {
    title: 'Agentrail could not load',
    description: 'Try again, or return to the home page to start over.',
  },
  actions: { retry: 'Try again', home: 'Return home' },
} as const;
