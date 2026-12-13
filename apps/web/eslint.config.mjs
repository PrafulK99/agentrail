import { fixupConfigRules } from '@eslint/compat';
import nextVitals from 'eslint-config-next/core-web-vitals';
import rootConfig from '../../eslint.config.mjs';

const backendBoundary = {
  group: [
    '@agentrail/api',
    '@agentrail/api/**',
    '@agentrail/db',
    '@agentrail/db/**',
    '**/apps/api/**',
    '**/packages/db/**',
  ],
  message:
    'Web consumes shared contracts; database and API internals belong behind the API boundary.',
};
const transportBoundary = {
  group: ['axios', 'axios/**'],
  message: 'Only api/client.ts owns Axios transport.',
};
const queryOperations = [
  'useQuery',
  'useInfiniteQuery',
  'useSuspenseQuery',
  'useSuspenseInfiniteQuery',
  'useQueries',
  'useSuspenseQueries',
  'queryOptions',
  'infiniteQueryOptions',
  'useMutation',
  'useQueryClient',
  'QueryClient',
];
const transportSyntax = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: 'Backend networking belongs in the API transport.',
  },
  {
    selector:
      "CallExpression[callee.object.name=/^(window|globalThis)$/][callee.property.name='fetch']",
    message: 'Backend networking belongs in the API transport.',
  },
  {
    selector: "NewExpression[callee.name='XMLHttpRequest']",
    message: 'Backend networking belongs in the API transport.',
  },
];
const cacheSyntax = [
  {
    selector:
      'CallExpression[callee.property.name=/^(invalidateQueries|setQueryData|setQueriesData|removeQueries|resetQueries)$/]',
    message: 'Cache changes belong in domain API modules.',
  },
];

// A screen shows an API refusal in the API's own words; its copy is only for a
// request that got no answer (SERVICE_RULES.md). Copy passed as the message
// would replace the refusal, so the message must come from a helper that
// chooses: readFailure for a read, writeErrorMessage for a write.
const ownErrorCopy = (element, prop) =>
  [
    'Literal',
    'JSXExpressionContainer > MemberExpression',
    'JSXExpressionContainer > Literal',
    'JSXExpressionContainer > TemplateLiteral',
    'JSXExpressionContainer > ConditionalExpression:not(:has(CallExpression))',
  ].map((value) => ({
    selector: `JSXOpeningElement[name.name='${element}'] > JSXAttribute[name.name='${prop}'] > ${value}`,
    message:
      "Pass readFailure(error, copy) or writeErrorMessage(error): a refusal is shown in the API's own words.",
  }));
const apiMessageSyntax = [
  ...ownErrorCopy('RequestError', 'message'),
  ...ownErrorCopy('CommandFeedback', 'errorMessage'),
];

const webConfig = [
  {
    ignores: ['features/auth/golden-hour-meadow/golden-hour-meadow.js'],
  },
  ...fixupConfigRules(
    nextVitals.filter((config) => config.name !== 'next/typescript'),
  ),
  ...rootConfig,
  { settings: { next: { rootDir: import.meta.dirname } } },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      complexity: ['warn', 15],
      'max-depth': ['warn', 4],
      'no-restricted-imports': [
        'error',
        { patterns: [backendBoundary, transportBoundary] },
      ],
    },
  },
  {
    files: ['api/client.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [backendBoundary] }],
    },
  },
  {
    files: ['api/**/*.{ts,tsx}'],
    ignores: ['api/client.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            backendBoundary,
            transportBoundary,
            {
              regex: '(^@agentrail/ui($|/)|(^|/)(features|components|app)/)',
              message: 'API modules cannot depend on presentation.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'features/**/*.{ts,tsx}',
      'components/**/*.{ts,tsx}',
      'app/**/*.{ts,tsx}',
      'lib/**/*.{ts,tsx}',
    ],
    ignores: [
      'app/providers.tsx',
      'lib/auth/session-boundary.tsx',
      'lib/auth/use-organization-transition.ts',
      'lib/auth/use-api.ts',
      'lib/auth/organization-actions.ts',
      'lib/auth/entry.server.ts',
      'lib/api-proxy.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tanstack/react-query',
              importNames: queryOperations,
              message:
                'Queries, mutations, and cache ownership belong in api/ or explicit query/session infrastructure.',
            },
            {
              name: '@agentrail/ui/components/empty',
              message:
                'Empty and error states use EmptyState or TableState. Do not compose Empty primitives in app code.',
            },
          ],
          patterns: [
            backendBoundary,
            transportBoundary,
            {
              regex:
                '(^|/)(api/(client|commands)(/|\\.|$)|lib/auth/use-api(\\.|$))|(^|/)requests(\\.[cm]?[jt]s)?$',
              allowTypeImports: true,
              message:
                'Consume domain hooks, not transport, request functions, or command executors.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...transportSyntax,
        ...cacheSyntax,
        ...apiMessageSyntax,
      ],
    },
  },
  {
    // Sign-in codes and reset links go to Customer.io from the server while
    // the person waits (lib/auth/auth-email.ts). That is a vendor call, not
    // traffic to the Argus API, so only the transport selectors are lifted.
    files: ['lib/auth/auth-email.ts'],
    rules: { 'no-restricted-syntax': ['error', ...cacheSyntax] },
  },
];
export default webConfig;
