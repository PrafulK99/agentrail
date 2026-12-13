import rootConfig from '../../eslint.config.mjs';

export default [
  ...rootConfig,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'axios',
                'axios/**',
                '@tanstack/react-query',
                '@tanstack/react-query/**',
                '@agentrail/api',
                '@agentrail/api/**',
                '@agentrail/db',
                '@agentrail/db/**',
                '@agentrail/web',
                '@agentrail/web/**',
                '@agentrail/web-auth',
                '@agentrail/web-auth/**',
                '**/apps/**',
                'server-only',
              ],
              message:
                'Shared UI receives data and callbacks; API, auth, and application state belong in the consuming app.',
            },
          ],
        },
      ],
    },
  },
];
