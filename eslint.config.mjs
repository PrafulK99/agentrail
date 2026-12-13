import { builtinModules } from 'node:module';
import nx from '@nx/eslint-plugin';
import eslintConfigPrettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';
import argus, { workspacePackageNames } from './scripts/eslint-rules/index.mjs';

const moduleBoundaryOptions = {
  banTransitiveDependencies: true,
  depConstraints: [
    {
      // apps/web -> packages/ui, contracts, config
      sourceTag: 'scope:web',
      onlyDependOnLibsWithTags: [
        'scope:ui',
        'scope:web',
        'scope:web-auth',
        'scope:contracts',
        'scope:config',
      ],
    },
    {
      sourceTag: 'scope:api',
      onlyDependOnLibsWithTags: [
        'scope:api',
        'scope:agent-identity',
        'scope:readiness-probe',
        'scope:contracts',
        'scope:db',
        'scope:config',
        'scope:agent-readiness',
        'scope:blob-storage',
        'scope:simulation-tokens',
        'scope:agent-views',
        'scope:capture-schema',
        'scope:journey-linker',
        'scope:telemetry',
      ],
    },
    {
      sourceTag: 'scope:web-auth',
      onlyDependOnLibsWithTags: [
        'scope:web-auth',
        'scope:contracts',
        'scope:config',
      ],
    },
    {
      // The MCP Apps views: built into HTML the API serves, they read only
      // the contracts' types.
      sourceTag: 'scope:agent-views',
      onlyDependOnLibsWithTags: [
        'scope:agent-views',
        'scope:contracts',
        'scope:config',
      ],
    },
    {
      sourceTag: 'scope:db',
      onlyDependOnLibsWithTags: ['scope:db', 'scope:config'],
    },
    {
      // The control plane's contracts re-export the readiness ones, so every
      // caller keeps one import.
      sourceTag: 'scope:contracts',
      onlyDependOnLibsWithTags: [
        'scope:contracts',
        'scope:readiness-contracts',
        'scope:config',
      ],
    },
    {
      // The wire shapes capture accepts: pure schemas, nothing of the linker.
      sourceTag: 'scope:agent-identity',
      onlyDependOnLibsWithTags: ['scope:agent-identity', 'scope:config'],
    },
    {
      sourceTag: 'scope:capture-schema',
      onlyDependOnLibsWithTags: ['scope:capture-schema', 'scope:config'],
    },
    {
      // Core's linker: explicit correlation keys in, journeys out. Pure, and
      // it reads nothing but the wire and stored shapes.
      sourceTag: 'scope:journey-linker',
      onlyDependOnLibsWithTags: [
        'scope:journey-linker',
        'scope:capture-schema',
        'scope:config',
      ],
    },
    {
      // The readiness schemas, the site rule and the destination policy:
      // open source, so nothing of the hosted product.
      sourceTag: 'scope:readiness-contracts',
      onlyDependOnLibsWithTags: ['scope:readiness-contracts', 'scope:config'],
    },
    {
      // The evaluator is open source: it reads the readiness contracts, never
      // the control plane's.
      sourceTag: 'scope:agent-readiness',
      onlyDependOnLibsWithTags: [
        'scope:agent-readiness',
        'scope:readiness-contracts',
        'scope:config',
      ],
    },
    {
      // The probe is open source: it reads sites for the evaluator and records
      // what it saw, reading only the evaluator and the readiness contracts.
      sourceTag: 'scope:readiness-probe',
      onlyDependOnLibsWithTags: [
        'scope:readiness-probe',
        'scope:agent-readiness',
        'scope:readiness-contracts',
        'scope:config',
      ],
    },
    {
      // What is published under Apache-2.0 builds from Apache-2.0 code alone.
      sourceTag: 'license:apache-2.0',
      onlyDependOnLibsWithTags: ['license:apache-2.0'],
    },
    {
      sourceTag: 'scope:simulation-runner',
      onlyDependOnLibsWithTags: [
        'scope:simulation-runner',
        'scope:contracts',
        'scope:config',
        'scope:blob-storage',
        'scope:simulation-tokens',
        'scope:telemetry',
      ],
    },
    {
      // The gateway forwards bytes it must not read. It needs the token
      // format and nothing else: no database, no contracts, no storage.
      sourceTag: 'scope:credential-gateway',
      onlyDependOnLibsWithTags: [
        'scope:credential-gateway',
        'scope:simulation-tokens',
        'scope:config',
        'scope:telemetry',
      ],
    },
    {
      // The signed things the control plane mints and its two counterparts
      // verify. It depends on nothing but shared configuration: a wire format
      // that could import an application would stop being one.
      sourceTag: 'scope:simulation-tokens',
      onlyDependOnLibsWithTags: ['scope:simulation-tokens', 'scope:config'],
    },
    {
      // How every service reports a failure, with no reporter's SDK. Shared
      // configuration only: it knows no application, so each service passes
      // its own ids and parts.
      sourceTag: 'scope:telemetry',
      onlyDependOnLibsWithTags: ['scope:telemetry', 'scope:config'],
    },
    {
      sourceTag: 'scope:blob-storage',
      onlyDependOnLibsWithTags: ['scope:blob-storage', 'scope:config'],
    },
    {
      sourceTag: 'scope:ui',
      onlyDependOnLibsWithTags: ['scope:ui', 'scope:config'],
    },
    {
      sourceTag: 'scope:config',
      onlyDependOnLibsWithTags: ['scope:config'],
    },
  ],
};
const brandVaultFence = {
  group: ['**/brand-vaults/**', '!**/brand-vaults/index.js'],
  message:
    'Other modules read the Brand Vault only through modules/brand-vaults/index.ts: the snapshot reader (readVaultSnapshot, currentVersionId), readUnreadableSources and the capture request lifecycle. Export what you need there..',
};

// Generation and judging each read the Brand
// Vault only through its snapshot reader, and generation also reads an
// attempt and its record (workflows from attempts: `findAttempt`,
// `loadAttemptRecord`); generation imports from judging only loadRecord,
// evaluateWorkflow, the record's types and its loader's error, and judging
// imports from workflows only offerShortestPath. Repeated for their
// repositories below, because one `no-restricted-imports` replaces another.
const snapshotReaderOnly = {
  group: ['**/brand-vaults/index.js'],
  allowImportNames: [
    'createSnapshotReader',
    'SnapshotReader',
    'findAttempt',
    'loadAttemptRecord',
  ],
  message:
    'Generation and judging read the Brand Vault only through its snapshot reader (readVaultSnapshot, currentVersionId) and the snapshot helpers in @agentrail/contracts; generation also reads an attempt and its record (findAttempt, loadAttemptRecord)..',
};
const generationFences = [
  brandVaultFence,
  snapshotReaderOnly,
  {
    group: [
      '**/simulation-judging/**',
      '!**/simulation-judging/workflow-evaluation.js',
      '!**/simulation-judging/record-loading.js',
      '!**/simulation-judging/judged-events.js',
    ],
    message:
      "Generation imports from judging only loadRecord, evaluateWorkflow and the record's types, from workflow-evaluation.ts, the record store and its error from record-loading.ts, and the event line format from judged-events.ts..",
  },
  {
    group: ['**/simulation-judging/judged-events.js'],
    allowImportNames: ['eventLine', 'oneLine', 'surfaceWords'],
    message:
      'Generation imports from judged-events.ts only the line format the workflow writer shares with the done judgement (eventLine, oneLine, surfaceWords)..',
  },
  {
    group: ['**/simulation-judging/record-loading.js'],
    allowImportNames: ['RecordStorage', 'RecordNotStoredError'],
    message:
      'Generation imports from record-loading.ts only RecordStorage and RecordNotStoredError..',
  },
  {
    group: ['**/simulation-judging/workflow-evaluation.js'],
    allowImportNames: [
      'loadRecord',
      'evaluateWorkflow',
      'JudgedRecord',
      'RecordStep',
    ],
    message:
      "Generation imports from judging only loadRecord, evaluateWorkflow and the record's types (JudgedRecord, RecordStep)..",
  },
];
const judgingFences = [
  brandVaultFence,
  snapshotReaderOnly,
  {
    group: ['**/workflows/**', '!**/workflows/shortest-path.js'],
    message:
      'Judging imports from workflows only offerShortestPath, from shortest-path.ts..',
  },
  {
    group: ['**/workflows/shortest-path.js'],
    allowImportNames: ['offerShortestPath'],
    message: 'Judging imports from workflows only offerShortestPath..',
  },
];
// Analytics reads the
// Brand Vault only through its snapshot reader, judging only for
// KIND_VERSIONS and workflows only for readVersionContents. Repeated for its
// repositories below, because one `no-restricted-imports` replaces another.
const analyticsFences = [
  brandVaultFence,
  {
    group: ['**/brand-vaults/index.js'],
    allowImportNames: ['createSnapshotReader', 'SnapshotReader'],
    message:
      'Analytics reads the Brand Vault only through its snapshot reader (readVaultSnapshot, currentVersionId)..',
  },
  {
    group: ['**/simulation-judging/**', '!**/simulation-judging/catalogue.js'],
    message:
      'Analytics imports from judging only KIND_VERSIONS, from catalogue.ts..',
  },
  {
    group: ['**/simulation-judging/catalogue.js'],
    allowImportNames: ['KIND_VERSIONS'],
    message: 'Analytics imports from judging only KIND_VERSIONS..',
  },
  {
    group: ['**/workflows/**', '!**/workflows/repository.js'],
    message:
      'Analytics imports from workflows only readVersionContents, from repository.ts..',
  },
  {
    group: ['**/workflows/repository.js'],
    allowImportNames: ['readVersionContents'],
    message: 'Analytics imports from workflows only readVersionContents..',
  },
];
// Recommendations reads the
// Brand Vault only through its snapshot reader and its facts' sources,
// Analytics only through its index, workflows only for readVersionContents
// and readWorkflowHeads, and of judging only loadRecord, placeOf, surfacesOf and
// two record types. Repeated for
// its repository below, because one `no-restricted-imports` replaces another.
const recommendationsFences = [
  brandVaultFence,
  {
    group: ['**/brand-vaults/index.js'],
    allowImportNames: [
      'createSnapshotReader',
      'SnapshotReader',
      'readFactSourceUrls',
      'readFactEvidence',
      'findCapturesOf',
    ],
    message:
      "Recommendations reads the Brand Vault only through its snapshot reader, its facts' sources and evidence, and its captures of public pages..",
  },
  {
    group: ['**/simulation-analytics/**', '!**/simulation-analytics/index.js'],
    message:
      'Recommendations imports from Analytics only its index: createSimulationAnalyticsService and the PassRun type..',
  },
  {
    group: [
      '**/simulation-judging/**',
      '!**/simulation-judging/record-loading.js',
      '!**/simulation-judging/workflow-evaluation.js',
      '!**/simulation-judging/run-facts.js',
      '!**/simulation-judging/surfaces.js',
    ],
    message:
      'Recommendations imports from judging only loadRecord (record-loading.ts), placeOf (run-facts.ts), surfacesOf (surfaces.ts) and the JudgedRecord and RecordStep types..',
  },
  {
    group: ['**/simulation-judging/run-facts.js'],
    allowImportNames: ['placeOf'],
    message:
      'Recommendations imports from run-facts only placeOf, the place as run..',
  },
  {
    group: ['**/simulation-judging/surfaces.js'],
    allowImportNames: ['surfacesOf'],
    message:
      'Recommendations imports from surfaces only surfacesOf, whose surface each step is on..',
  },
  {
    group: ['**/simulation-judging/record-loading.js'],
    allowImportNames: ['loadRecord', 'RecordNotStoredError', 'RecordStorage'],
    message:
      'Recommendations imports from judging only loadRecord, RecordNotStoredError and RecordStorage..',
  },
  {
    group: ['**/simulation-judging/workflow-evaluation.js'],
    allowImportNames: ['JudgedRecord', 'RecordStep'],
    message:
      'Recommendations imports from judging only the JudgedRecord and RecordStep types..',
  },
  {
    group: ['**/workflows/**', '!**/workflows/repository.js'],
    message:
      'Recommendations imports from workflows only readVersionContents and readWorkflowHeads, from repository.ts..',
  },
  {
    group: ['**/workflows/repository.js'],
    allowImportNames: ['readVersionContents', 'readWorkflowHeads'],
    message:
      'Recommendations imports from workflows only readVersionContents and readWorkflowHeads..',
  },
];
const repositoryFastifyPath = {
  name: 'fastify',
  message:
    'Repositories issue Kysely queries only: no HTTP, no business branching, no pool or transaction creation. HTTP stops at routes.ts. See apps/api/AGENTS.md.',
};

const unversionedInngestNames = [
  {
    selector:
      "CallExpression[callee.property.name='createFunction'] > ObjectExpression > Property[key.name='id'] > Literal[value=/[-_.]v[0-9]+$/]",
    message:
      'Inngest function IDs carry no version: changed code keeps its ID, and a rewrite is a new function with its own name. See AGENTS.md.',
  },
  {
    selector: 'Literal[value=/^[a-z0-9_-]+([.\\x2F][a-z0-9_-]+)*[.]v[0-9]+$/]',
    message:
      "Event names carry no version: the sender and the receiver ship in one deploy, and a breaking payload change uses the event's `v` field. See AGENTS.md.",
  },
];

// Stored workflow content is version 1 or version 2: one reader reads both
// (workflows LLD D9), and writes are checked by name in the contracts file.
const storedWorkflowContentReads = [
  {
    selector:
      'CallExpression[callee.object.name=/^workflowContent(V1)?Schema$/][callee.property.name=/^(parse|safeParse)$/]',
    message:
      'Stored workflow content is read only through readWorkflowContent from @agentrail/contracts, which reads version 1 or version 2.',
  },
];

// Google authentication belongs to the hosted Cloud Run adapter.
const googleAuthOutsideHostingAdapter = [
  {
    selector:
      ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=/^google-auth-library(\\x2F|$)/]',
    message:
      "google-auth-library is imported only by the hosted product's Cloud Run adapter: take a GoogleAccessTokens from it instead.",
  },
];
// Core runs without the hosted product and imports nothing
// under cloud/, no Cloud workspace package, and no SDK of a service only the
// hosted product holds an account with (argus/core-import-fence, which checks
// static, dynamic and `require` imports and relative paths into cloud/).
const CORE_FORBIDDEN_IMPORTS = [
  '@agentrail/cloud-*',
  '@agentrail/infra-*',
  '@clickhouse/client',
  '@workos-inc/*',
  '@vercel/sandbox',
  'google-auth-library',
  '@aws-sdk/client-batch',
  '@aws-sdk/client-sqs',
  '@aws-sdk/client-cloudwatch',
  '@aws-sdk/client-s3',
  'sqs-consumer',
  '@sentry/*',
];

// The readiness packages are open source and deterministic: no sign-in,
// warehouse, billing, model or error-reporting SDK, loaded statically or
// dynamically. The probe may also read the engine; the CLI bundles all three.
const hostedServiceSdks = {
  group: [
    '@workos-inc/*',
    '@clickhouse/*',
    'stripe',
    'stripe/*',
    'openai',
    'openai/*',
    '@anthropic-ai/*',
    '@sentry/*',
  ],
  message:
    'The readiness packages are open source and deterministic: no sign-in, warehouse, billing, model or error-reporting SDK.',
};
const readinessFences = [
  {
    group: [
      '@agentrail/*',
      '!@agentrail/readiness-contracts',
      '!@agentrail/readiness-contracts/*',
    ],
    message:
      'The engine and contracts import only @agentrail/readiness-contracts.',
  },
  hostedServiceSdks,
];
const applicationImports = {
  group: ['apps/**', '**/apps/**'],
  message: 'Readiness libraries cannot import application code.',
};
const probeFences = [
  {
    group: [
      '@agentrail/*',
      '!@agentrail/readiness-contracts',
      '!@agentrail/readiness-contracts/*',
      '!@agentrail/agent-readiness',
    ],
    message:
      'The probe imports only @agentrail/agent-readiness and @agentrail/readiness-contracts.',
  },
  hostedServiceSdks,
  applicationImports,
];
const dynamicFences = (allowed, message) => {
  const banned = `/^(?:@agentrail\\/(?!${allowed})|@workos-inc\\/|@clickhouse\\/|stripe(?:\\/|$)|openai(?:\\/|$)|@anthropic-ai\\/|@sentry\\/)/u`;
  return [
    'ImportExpression > Literal.source',
    'ImportExpression > TemplateLiteral.source > TemplateElement',
    "CallExpression[callee.name='require'] > Literal.arguments:first-child",
    "CallExpression[callee.name='require'] > TemplateLiteral.arguments:first-child > TemplateElement",
    "CallExpression[callee.callee.name='createRequire'] > Literal.arguments:first-child",
    "CallExpression[callee.callee.name='createRequire'] > TemplateLiteral.arguments:first-child > TemplateElement",
  ].map((parent) => ({
    selector: parent.endsWith('TemplateElement')
      ? `${parent}[value.cooked=${banned}]`
      : `${parent}[value=${banned}]`,
    message,
  }));
};
const networkModules = [
  'dgram',
  'dns',
  'http',
  'http2',
  'https',
  'net',
  'tls',
  'undici',
].flatMap((name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`]);

export default tseslint.config(
  {
    ignores: [
      '**/.nx/**',
      '**/container-dist/**',
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/test-results/**',
      '**/.next/**',
      '**/migration-dist/**',
      '**/next-env.d.ts',
      '**/test/fixtures/**',
    ],
  },

  {
    files: ['**/*.{ts,mts,cts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    ignores: ['**/eslint.config.{js,cjs,mjs,ts,cts,mts}'],
    plugins: {
      '@nx': nx,
    },
    rules: {
      '@nx/enforce-module-boundaries': ['error', moduleBoundaryOptions],
    },
  },
  {
    // Next resolves these three edition entrypoints from the app's tsconfig.
    basePath: import.meta.dirname,
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          ...moduleBoundaryOptions,
          allow: [
            '^@edition/(auth-adapter|auth-config\\.server|destinations)$',
          ],
        },
      ],
    },
  },
  {
    // agentrail-core is declared in both apps. Its ESM-only exports hide
    // the manifest and entry point from Nx's CommonJS resolver.
    basePath: import.meta.dirname,
    files: ['apps/api/**/*.ts'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        { ...moduleBoundaryOptions, allow: ['^agentrail-core$'] },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['packages/web-auth/src/rotation.ts'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        { ...moduleBoundaryOptions, allow: ['^lru-cache$'] },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/*.{ts,mts,cts,tsx}'],
    plugins: { argus },
    rules: {
      'argus/no-swallowed-errors': 'error',
      'argus/no-unexamined-catch': 'error',
      'argus/no-version-suffix': 'error',
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/*.{ts,mts,cts,tsx}'],
    ignores: ['packages/contracts/src/money.ts'],
    rules: { 'argus/one-money-format': 'error' },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/src/**/*.{ts,mts,cts,tsx}'],
    ignores: ['**/src/cli/**'],
    plugins: { argus },
    rules: { 'argus/no-plain-error': 'error' },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/src/**/*.{ts,mts,cts,tsx}'],
    rules: {
      'preserve-caught-error': ['error', { requireCatchParameter: true }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'argus/error-message': 'error',
      'no-await-in-loop': 'warn',
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'packages/{agent-readiness,readiness-contracts,readiness-probe}/**/*.ts',
      'packages/{agent-identity,blob-storage,capture-schema,contracts,db,journey-linker,simulation-tokens,telemetry}/**/*.ts',
      'apps/{api,credential-gateway,simulation-runner}/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      complexity: ['warn', 15],
      'max-depth': ['warn', 4],
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'packages/{agent-readiness,readiness-contracts,readiness-probe}/src/**/*.ts',
      'packages/{agent-identity,capture-schema,contracts,db,journey-linker,simulation-tokens,telemetry}/src/**/*.ts',
      'apps/{api,credential-gateway,simulation-runner}/src/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'packages/readiness-contracts/**/*.{ts,mts,cts}',
      'packages/agent-readiness/**/*.{ts,mts,cts}',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: readinessFences }],
      'no-restricted-syntax': [
        'error',
        ...dynamicFences(
          'readiness-contracts(?:\\/|$)',
          'The engine and contracts load no hosted-product SDK and no other workspace package.',
        ),
      ],
    },
  },
  {
    // The engine scores retained observations: it never reaches the network.
    basePath: import.meta.dirname,
    files: ['packages/agent-readiness/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: networkModules,
              message:
                'The readiness engine consumes retained observations and cannot access the network.',
            },
            {
              group: [
                'fastify',
                'fastify/**',
                'kysely',
                'kysely/**',
                'pg',
                'pg/**',
              ],
              message:
                'The readiness engine cannot import a database or server framework.',
            },
            ...readinessFences,
            applicationImports,
          ],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['packages/readiness-probe/**/*.{ts,mts,cts}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: probeFences }],
      'no-restricted-syntax': [
        'error',
        ...dynamicFences(
          'readiness-contracts(?:\\/|$)|agent-readiness$',
          'The probe loads no hosted-product SDK and no workspace package but the engine and contracts.',
        ),
      ],
    },
  },
  {
    // The contracts run in the browser too.
    basePath: import.meta.dirname,
    files: ['packages/readiness-contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: builtinModules.map((name) => ({
            name,
            message: 'The readiness contracts run in the browser too.',
          })),
          patterns: [
            {
              group: ['node:*'],
              message: 'The readiness contracts run in the browser too.',
            },
            ...readinessFences,
          ],
        },
      ],
    },
  },

  {
    basePath: import.meta.dirname,
    files: ['packages/agent-identity/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'],
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./)|(?:^|/)\\.\\.(?:/|$)',
              caseSensitive: true,
              message: 'Agent identity may import only package-local modules.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message:
            'packages/agent-identity/src is pure and cannot use dynamic import().',
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    // Core's deterministic linker joins steps on explicit correlation keys
    // alone: pure, reading only the wire and stored shapes, and never the
    // caller facts (address, User-Agent, TLS and header fingerprints, client
    // self-descriptions) an inferring engine scores. Reading `actor` at all is
    // how such a signal would enter, so it is refused by name.
    files: ['packages/journey-linker/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'],
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(?!@agentrail/capture-schema$|\\./)|(?:^|/)\\.\\.(?:/|$)',
              caseSensitive: true,
              message:
                'The deterministic linker may import only package-local modules and @agentrail/capture-schema.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message:
            'packages/journey-linker/src is pure and cannot use dynamic import().',
        },
        {
          selector:
            ':matches(MemberExpression[property.name=/^(actor|clientAddress|crowdAddress)$/], MemberExpression[property.value=/^(actor|clientAddress|crowdAddress)$/], Property[key.name=/^(actor|clientAddress|crowdAddress)$/], Property[key.value=/^(actor|clientAddress|crowdAddress)$/], Identifier[name=/^(clientAddress|crowdAddress)$/])',
          message:
            'The deterministic linker joins on explicit correlation keys only: never an address, User-Agent, TLS or header fingerprint, or any other caller fact.',
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    // The simulation runner's one structural claim, made a check rather than a
    // convention: `execute-run.ts` names the steps and the outcome. Docker
    // lives in `container/`, the filesystem in `execution/run-workspace.ts`,
    // and where the record is written is decided in `composition.ts`. The
    // reason it matters is that this is the file every later increment adds a
    // step to.
    files: ['apps/simulation-runner/src/execution/execute-run.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:child_process', 'node:fs', 'node:fs/promises'],
              message:
                'execute-run.ts is the sequence only. Docker belongs in container/agent-container.ts, the run directory in execution/run-workspace.ts, and the record destinations are supplied by composition.ts. See apps/simulation-runner/AGENTS.md.',
            },
          ],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'apps/api/src/modules/workflows/**/*.ts',
      'apps/api/src/modules/scenarios/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: generationFences }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/simulation-judging/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: judgingFences }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/simulation-analytics/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: analyticsFences }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/recommendations/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: recommendationsFences }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/**/*.ts'],
    ignores: [
      'apps/api/src/modules/brand-vaults/**',
      'apps/api/src/modules/workflows/**',
      'apps/api/src/modules/scenarios/**',
      'apps/api/src/modules/simulation-judging/**',
      'apps/api/src/modules/simulation-analytics/**',
      'apps/api/src/modules/recommendations/**',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: [brandVaultFence] }],
    },
  },
  // Structural fences for the API module layout. Each message teaches the fix,
  // because the error is the rule's documentation. These replace the prose
  // versions that used to live in apps/api/AGENTS.md: a rule the build
  // enforces does not also need to be read.
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/**/routes.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'kysely',
              message:
                'routes.ts talks HTTP only: bind a schema, call one service function, map the result to a status code. Database access belongs in a repository behind a service. See apps/api/AGENTS.md.',
            },
            {
              name: '@agentrail/db',
              message:
                'routes.ts talks HTTP only. Database access belongs in a repository behind a service. See apps/api/AGENTS.md.',
            },
          ],
          patterns: [
            {
              group: [
                '*repository',
                '*repository.js',
                '**/*repository',
                '**/*repository.js',
              ],
              message:
                'routes.ts must not import a repository. Call a service; the service owns the transaction and calls the repository. See apps/api/AGENTS.md.',
            },
            brandVaultFence,
          ],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/modules/**/schema.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '*service',
                '*service.js',
                '**/*service',
                '**/*service.js',
                '*repository',
                '*repository.js',
                '**/*repository',
                '**/*repository.js',
              ],
              message:
                'schema.ts holds Zod request/response schemas and imports nothing from services or repositories. Shared types belong in @agentrail/contracts or a types-only module.',
            },
            brandVaultFence,
          ],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/**/repository.ts', 'apps/api/src/**/*-repository.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'fastify',
              message:
                'Repositories issue Kysely queries only: no HTTP, no business branching, no pool or transaction creation. HTTP stops at routes.ts. See apps/api/AGENTS.md.',
            },
          ],
          patterns: [brandVaultFence],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    // The generation and judging fences above and the repository fence
    // together, for their repositories: one `no-restricted-imports` replaces
    // another.
    files: [
      'apps/api/src/modules/workflows/**/repository.ts',
      'apps/api/src/modules/workflows/**/*-repository.ts',
      'apps/api/src/modules/scenarios/**/repository.ts',
      'apps/api/src/modules/scenarios/**/*-repository.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [repositoryFastifyPath], patterns: generationFences },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'apps/api/src/modules/simulation-judging/**/repository.ts',
      'apps/api/src/modules/simulation-judging/**/*-repository.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [repositoryFastifyPath], patterns: judgingFences },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'apps/api/src/modules/simulation-analytics/**/repository.ts',
      'apps/api/src/modules/simulation-analytics/**/*-repository.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [repositoryFastifyPath], patterns: analyticsFences },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: [
      'apps/api/src/modules/recommendations/**/repository.ts',
      'apps/api/src/modules/recommendations/**/*-repository.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [repositoryFastifyPath], patterns: recommendationsFences },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/inngest/functions/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'kysely',
              message:
                'Inngest functions are entry adapters: parse the event with a Zod schema, call a service, return. Database access belongs in a repository behind a service. See apps/api/AGENTS.md.',
            },
          ],
          patterns: [
            {
              group: [
                '*repository',
                '*repository.js',
                '**/*repository',
                '**/*repository.js',
              ],
              message:
                'Inngest functions must not import a repository. Call a service; the service owns the transaction. See apps/api/AGENTS.md.',
            },
          ],
        },
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/**/*.ts', 'apps/api/test/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...unversionedInngestNames,
        ...storedWorkflowContentReads,
        ...googleAuthOutsideHostingAdapter,
      ],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/cli/**', 'apps/api/src/errors/**'],
    rules: {
      'argus/no-plain-error': ['error', { handlerOnly: ['InternalError'] }],
    },
  },
  {
    basePath: import.meta.dirname,
    files: ['{apps,packages}/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    plugins: { argus },
    rules: {
      'argus/core-import-fence': [
        'error',
        {
          forbidden: CORE_FORBIDDEN_IMPORTS,
          repositoryRoot:
            process.env.AGENTRAIL_WORKSPACE_ROOT || import.meta.dirname,
          coreRoot: import.meta.dirname,
          // Core imports only its own @agentrail/* packages, read from its
          // workspaces: any other name in the scope is the hosted product's.
          ownScope: '@agentrail/',
          ownPackages: workspacePackageNames(import.meta.dirname, [
            'apps',
            'packages',
            'cli',
            'action',
          ]),
          cloudRoot: `${process.env.AGENTRAIL_WORKSPACE_ROOT || import.meta.dirname}/cloud`,
        },
      ],
    },
  },

  // The CLI and the repository scripts: strict type-checked.
  {
    files: ['cli/**/*.ts', 'scripts/**/*.mts'],
    extends: [
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Exhaustive switches over closed unions are the house style.
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true },
      ],
    },
  },
  {
    // `agentrail check` contacts only the URL it scans: no session,
    // telemetry or update check is reachable from it.
    files: ['cli/src/commands/check*.ts', 'cli/src/check/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/instrumentation.js',
                '**/updates.js',
                '**/runtime.js',
                '**/program.js',
                '**/session.js',
                '**/mcp.js',
                '**/login.js',
                '**/credentials.js',
                'agentrail-cli-sdk',
                '@modelcontextprotocol/*',
                '@napi-rs/keyring',
              ],
              message:
                'agentrail check contacts only the URL it scans: it never loads telemetry, update checks or sign-in code.',
            },
          ],
        },
      ],
    },
  },
  eslintConfigPrettier,
);
