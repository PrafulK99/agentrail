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
                '@agentrail/api',
                '@agentrail/api/**',
                '@agentrail/db',
                '@agentrail/db/**',
                '**/apps/**',
              ],
              message:
                'A view runs inside an MCP host with only what its tool returned and the tools it may call: no server code.',
            },
          ],
        },
      ],
    },
  },
];
