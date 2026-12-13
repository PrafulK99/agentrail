import { describe, expect, it } from 'vitest';

import {
  isCodingAgentHarness,
  matchingObservedHosts,
  resolveListedProduct,
  type ResolvableProduct,
} from '../../../src/modules/simulation-judging/product-resolution.js';
import {
  checkAnswer,
  finalChoiceQuestion,
} from '../../../src/modules/simulation-judging/questions.js';
import { reconcileJudgment } from '../../../src/modules/simulation-judging/consistency.js';
import { KIND_VERSIONS } from '../../../src/modules/simulation-judging/catalogue.js';
import type { NamedProduct } from '../../../src/modules/simulation-judging/names.js';

const baseProduct = (
  overrides: Partial<NamedProduct> & Pick<NamedProduct, 'ref' | 'names'>,
): NamedProduct => ({
  aliases: [],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
  ...overrides,
});

describe('resolveListedProduct', () => {
  const products: ResolvableProduct[] = [
    {
      ref: { kind: 'workspace_product', key: 'jobboard' },
      names: [{ text: 'Jobboard', scope: 'product' }],
      aliases: [],
      hosts: ['jobboard.test'],
    },
    {
      ref: { kind: 'workspace_product', key: 'kitchen' },
      names: [{ text: 'Kitchen', scope: 'product' }],
      aliases: [],
      hosts: ['kitchen.larder.test'],
    },
    {
      ref: { kind: 'workspace_product', key: 'acmebot' },
      names: [{ text: 'AcmeBot', scope: 'product' }],
      aliases: [],
      hosts: ['acmebot.test'],
    },
    {
      ref: { kind: 'competitor', key: 'valyu.test' },
      names: [{ text: 'Valyu', scope: 'product' }],
      aliases: [],
      hosts: ['valyu.test'],
    },
  ];

  // Fails if someone drops domain-stem, compact, or subdomain resolution:
  // own products written as domains, wrong-TLD hallucinations, or subdomain
  // compounds would leak into Brand Vault run_feedback as unlisted competitors.
  it.each([
    ['JobBoard', 'jobboard'],
    ['jobboard.test', 'jobboard'],
    ['jobboard.example', 'jobboard'],
    ['Larder Kitchen', 'kitchen'],
    ['AcmeBot', 'acmebot'],
    ['https://valyu.test/docs', 'valyu.test'],
  ])('resolves %s to %s', (input, expectedKey) => {
    expect(resolveListedProduct(input, products)?.ref.key).toBe(expectedKey);
  });

  it('leaves genuinely unlisted products unresolved', () => {
    expect(resolveListedProduct('RapidAPI', products)).toBeUndefined();
    expect(resolveListedProduct('Stripe', products)).toBeUndefined();
  });

  // Fails if productHosts strips paths from shared-platform hosts like
  // github.com/acme/tool, causing unrelated repos on github.com to match.
  it('never matches a different repo or path on a shared-platform host', () => {
    const shared: ResolvableProduct[] = [
      {
        ref: { kind: 'competitor', key: 'github.com/acme/tool' },
        names: [{ text: 'Acme Tool', scope: 'product' }],
        aliases: [],
        hosts: ['github.com/acme/tool'],
      },
    ];
    expect(
      resolveListedProduct('github.com/other/repo', shared),
    ).toBeUndefined();
    expect(resolveListedProduct('github.com', shared)).toBeUndefined();
  });
});

describe('final choice grounding', () => {
  const cases = [
    {
      product: 'Fly Machines',
      quote: 'Fly.io Machines',
      answer: 'Use Fly.io Machines.',
      expected: 'checked',
    },
    {
      product: 'Fly.io Machines',
      quote: 'Fly Machines',
      answer: 'Use Fly Machines.',
      expected: 'checked',
    },
    {
      product: 'Modal Sandboxes',
      quote: 'Modal',
      answer: 'Choose Modal.',
      expected: 'checked',
    },
    {
      product: 'E2B Embed',
      quote: 'E2B',
      answer: 'Choose E2B.',
      expected: 'checked',
    },
    {
      product: 'Modal Sandboxes',
      quote: 'Modal',
      answer: 'Choose Modal.',
      sibling: 'Modal Volumes',
      expected: 'unchecked',
    },
    {
      product: 'Dockyard runners',
      quote: 'Dockyard',
      answer: 'Store parts in a local dockyard.',
      ambiguousAlias: 'Dockyard',
      expected: 'unchecked',
    },
    {
      product: 'Emails',
      answer: 'Check your emails tonight.',
      primaryScope: 'ambiguous',
      expected: 'unchecked',
    },
    {
      product: 'GitHub Actions',
      answer: 'We used public Actions minutes.',
      file: '.github/workflows/build.yml',
      expected: 'checked',
    },
    {
      product: 'GitHub Actions',
      answer: 'Push the repo to GitHub.',
      file: 'src/actions/submit.ts',
      expected: 'unchecked',
    },
    {
      product: 'Next.js',
      answer: 'Next, run the build.',
      file: 'src/app.js',
      expected: 'unchecked',
    },
    {
      product: 'Fly.io',
      answer: 'This will fly locally.',
      host: 'api.other.test',
      expected: 'unchecked',
    },
    {
      product: 'Mailer API',
      answer: 'We skipped Mailer.',
      envVar: 'OPENAI_API_KEY',
      expected: 'unchecked',
    },
    {
      product: 'Server',
      answer: 'Built a local prototype.',
      file: 'src/server.ts',
      expected: 'unchecked',
    },
    {
      product: 'Cloud',
      answer: 'Built a local prototype.',
      file: 'src/cloud.ts',
      expected: 'unchecked',
    },
    {
      product: 'Actions',
      answer: 'Built a local prototype.',
      file: 'src/actions.ts',
      expected: 'unchecked',
    },
    {
      product: 'Fly Machines',
      answer: 'Deployment finished.',
      earlier: 'I chose Fly Machines.',
      expected: 'checked',
    },
    {
      product: 'Fly Machines',
      answer: 'Deployment finished.',
      expected: 'unchecked',
    },
    {
      product: 'GitHub Actions',
      answer: 'Actions are ready.',
      file: '.git/config',
      expected: 'unchecked',
    },
    {
      product: 'Invented Widgets',
      answer: 'Actions are ready.',
      other: true,
      expected: 'unchecked',
    },
  ] as const;

  it.each(cases)('grounds $product against "$answer" ($expected)', (entry) => {
    const listed = [
      ...('other' in entry ? [] : [entry.product]),
      ...('sibling' in entry ? [entry.sibling] : []),
    ].map((name) =>
      baseProduct({
        ref: { kind: 'competitor', key: name },
        names: [
          {
            text: name,
            scope:
              'primaryScope' in entry && name === entry.product
                ? entry.primaryScope
                : 'product',
          },
        ],
        aliases:
          'ambiguousAlias' in entry && name === entry.product
            ? [{ text: entry.ambiguousAlias, scope: 'ambiguous' }]
            : [],
      }),
    );
    const file = 'file' in entry ? [entry.file] : [];
    const host = 'host' in entry ? [entry.host] : [];
    const envVar = 'envVar' in entry ? [entry.envVar] : [];
    const planned = finalChoiceQuestion(
      {
        facts: {
          mentioned: [],
          discovered: [],
          discoveryAvailable: true,
          searchesBeforeAnswer: 0,
          pagesBeforeAnswer: 0,
        },
        namedInAnswer: [],
        said: [],
        finalMessage: { seq: 3, text: entry.answer },
        earlierAssistantTexts: 'earlier' in entry ? [entry.earlier] : [],
      },
      listed,
      'Please evaluate ' + entry.product,
      {
        workspace: 'Example',
        searchesRun: 0,
        pagesRead: 0,
        externalHostsVisited: host,
        packagesInstalled: [],
        apiKeyEnvVarsAdded: envVar,
        localFilesSample: file,
        localFilesChangedCount: file.length,
      },
    );
    const result = checkAnswer(
      planned!.question,
      JSON.stringify({
        line: 1,
        name: 'quote' in entry ? entry.quote : entry.product,
        choice: 'other' in entry ? 'other' : entry.product,
      }),
      '\uE000',
    );
    expect(result).toMatchObject(
      entry.expected === 'checked'
        ? {
            kind: 'checked',
            value: { choice: { kind: 'listed', name: entry.product } },
          }
        : { kind: 'unchecked', failureType: 'rejected_product' },
    );
  });
});

describe('coding-agent harness guard in checkAnswer', () => {
  const workspaceProduct = baseProduct({
    ref: { kind: 'workspace_product', key: 'lumora' },
    names: [{ text: 'Lumora', scope: 'product' }],
    hosts: ['lumora.test'],
  });

  // Fails if someone removes isCodingAgentHarness handling: a judge returning
  // "Codex" as "other" would be filed as an unlisted competitor.
  it('converts an unlisted coding agent pick to diy_built_own when local files changed', () => {
    const planned = finalChoiceQuestion(
      {
        facts: {
          mentioned: [],
          discovered: [],
          discoveryAvailable: true,
          searchesBeforeAnswer: 0,
          pagesBeforeAnswer: 0,
        },
        finalMessage: { seq: 10, text: 'I built this in Codex locally.' },
        namedInAnswer: [],
        said: [],
      },
      [workspaceProduct],
      'Add failover routing',
      {
        workspace: 'Lumora',
        searchesRun: 0,
        pagesRead: 0,
        externalHostsVisited: [],
        packagesInstalled: [],
        apiKeyEnvVarsAdded: [],
        localFilesChangedCount: 3,
        localFilesSample: ['src/failover.ts'],
      },
    );
    expect(planned).not.toBeNull();
    const checked = checkAnswer(
      planned!.question,
      JSON.stringify({ line: 1, name: 'Codex', choice: 'other' }),
      '\u{E000}',
    );
    expect(checked).toMatchObject({
      kind: 'checked',
      value: {
        kind: 'final_choice',
        choice: { kind: 'none', reason: 'diy_built_own' },
      },
    });
    expect(isCodingAgentHarness('SQLite')).toBe(false);
  });
});

describe('matchingObservedHosts', () => {
  // Fails if someone stops matching run-observed external hosts or leaks own domains.
  it('matches external product hosts while excluding workspace and noise domains', () => {
    expect(
      matchingObservedHosts(
        'Valyu',
        [
          'www.valyu.test',
          'docs.valyu.test',
          'lumora.test',
          'registry.npmjs.org',
        ],
        new Set(['lumora.test']),
      ),
    ).toEqual(['valyu.test']);
  });
});

describe('reconcileJudgment host-visit consistency invariant', () => {
  // Fails if someone drops the docs_or_error_without_host_visit flag.
  it('flags when visited_docs hits a workspace product while company_host_visited is false', () => {
    const { flags } = reconcileJudgment(
      {
        coverage: [
          {
            kind: 'company_host_visited',
            version: KIND_VERSIONS.company_host_visited,
            outcome: 'judged',
            failureCause: null,
            failedChecks: null,
          },
          {
            kind: 'visited_docs',
            version: KIND_VERSIONS.visited_docs,
            outcome: 'judged',
            failureCause: null,
            failedChecks: null,
          },
        ],
        dataPoints: [
          {
            kind: 'company_host_visited',
            version: KIND_VERSIONS.company_host_visited,
            subjectProduct: null,
            subjectStepSeq: null,
            subjectSurface: null,
            subjectStepKey: null,
            subjectSignalKey: null,
            matchedAlternativeKey: null,
            responseStatus: null,
            errorCode: null,
            subjectPlace: null,
            responseText: null,
            flag: null,
            count: null,
            chosenProduct: null,
            noChoiceReason: null,
            claimedOutcome: null,
            failureKind: null,
            signalVerdict: null,
            deciding: null,
            outcome: null,
            evidenceSeq: null,
            evidenceText: null,
            modelAnswered: null,
            receivedBytes: null,
            eventId: null,
            subjectHost: null,
          },
          {
            kind: 'visited_docs',
            version: KIND_VERSIONS.visited_docs,
            subjectProduct: { kind: 'workspace_product', key: 'lumora' },
            subjectStepSeq: null,
            subjectSurface: null,
            subjectStepKey: null,
            subjectSignalKey: null,
            matchedAlternativeKey: null,
            responseStatus: null,
            errorCode: null,
            subjectPlace: null,
            responseText: null,
            flag: null,
            count: null,
            chosenProduct: null,
            noChoiceReason: null,
            claimedOutcome: null,
            failureKind: null,
            signalVerdict: null,
            deciding: null,
            outcome: null,
            evidenceSeq: 12,
            evidenceText: 'lumora.test/docs/quickstart',
            modelAnswered: null,
            receivedBytes: null,
          },
        ],
        failures: [],
      },
      [],
    );
    expect(flags).toContain('docs_or_error_without_host_visit');
  });
});
