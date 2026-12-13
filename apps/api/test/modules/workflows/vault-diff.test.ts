import { readFileSync } from 'node:fs';
import {
  readBrandVaultSnapshot,
  readWorkflowContent,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import { diffVault } from '../../../src/modules/workflows/vault-diff.js';
import {
  BUILDRUNNER,
  buildrunnerSnapshot,
  PARCELBOX,
  PARCELBOX_FACT,
  parcelboxSnapshot,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  DBCLOUD_FACT,
  dbcloudFacts,
  dbcloudSnapshot,
} from '../../support/brand-vault-snapshots.js';

const first = mailerSnapshot();
const { content: written } = buildWorkflowContent(first, {
  title: 'Send an email',
  steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
  results: [
    {
      title: 'An email was accepted',
      confirmsStep: 1,
      confirmedBy: MAILER_FACT.sendApi,
      readBack: null,
      repoFile: null,
    },
  ],
  seeds: [],
  starter: 'nextjs',
  personFirst: [],
  overlayFiles: [],
});
const content = readWorkflowContent(written);
const sendEmail = {
  workflowId: '01a1a517-edb6-7b77-8b3a-4e69cb9b1001',
  productKey: 'mailer',
  capabilityKey: 'send-email',
  archived: false,
  basis: { content, snapshot: first },
};

function refresh(
  change: (
    facts: ReturnType<typeof mailerFacts>,
  ) => ReturnType<typeof mailerFacts>,
) {
  return mailerSnapshot(
    change(mailerFacts()),
    [],
    '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e00',
  );
}

describe('diffVault', () => {
  // Fails if someone reads a step's recorded-event cites as fact ids: no
  // vault holds an event, so every workflow written from an attempt would
  // read as changed and be redrafted on each vault version (workflows LLD
  // D9). Synthetic: the event cite is added to the Mailer step.
  it('redrafts a step that cites a recorded event only when a fact it cites changed', () => {
    const [step] = content.steps;
    if (step === undefined) throw new Error('expected a step');
    const fromAttempt = {
      ...sendEmail,
      basis: {
        ...sendEmail.basis,
        content: {
          ...content,
          steps: [
            {
              ...step,
              cites: [
                ...step.cites,
                {
                  record: 'attempt' as const,
                  id: '01a1a517-edb6-7b77-8b3a-4e69cb9b1aaa',
                  file: 'network' as const,
                  seq: 12,
                },
              ],
            },
          ],
        },
      },
    };
    const unchanged = refresh((facts) => facts);
    const sendChanged = refresh((facts) =>
      facts.map((each) =>
        each.id === MAILER_FACT.sendApi
          ? { ...each, id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e99' }
          : each,
      ),
    );

    expect(
      diffVault({ snapshot: unchanged, workflows: [fromAttempt] }).toDraft,
    ).toEqual([]);
    expect(
      diffVault({ snapshot: sendChanged, workflows: [fromAttempt] }).toDraft,
    ).toMatchObject([{ changedFacts: [MAILER_FACT.sendApi] }]);
  });

  it('leaves a workflow alone when only facts it does not cite changed', () => {
    const next = refresh((facts) =>
      facts.map((each) =>
        each.id === MAILER_FACT.category
          ? {
              ...each,
              value: { need: 'send marketing email', category: 'email API' },
            }
          : each,
      ),
    );

    expect(
      diffVault({ snapshot: next, workflows: [sendEmail] }).toDraft,
    ).toEqual([]);
  });

  it('drafts a workflow again when an operation it cites changed', () => {
    const changed = '0194a1d8-2b3c-7d4e-8f50-000000000999';
    const next = refresh((facts) =>
      facts.map((each) =>
        each.id === MAILER_FACT.sendApi
          ? { ...each, id: changed, value: { op: 'POST /emails/send' } }
          : each,
      ),
    );

    expect(
      diffVault({ snapshot: next, workflows: [sendEmail] }).toDraft,
    ).toEqual([
      {
        productKey: 'mailer',
        capabilityKey: 'send-email',
        workflowId: sendEmail.workflowId,
        changedFacts: [MAILER_FACT.sendApi],
      },
    ]);
  });

  it('drafts a capability with no workflow, and never one an Admin archived', () => {
    expect(diffVault({ snapshot: first, workflows: [] }).toDraft).toMatchObject(
      [{ capabilityKey: 'send-email' }],
    );
    expect(
      diffVault({
        snapshot: first,
        workflows: [{ ...sendEmail, archived: true }],
      }).toDraft,
    ).toEqual([]);
  });

  it('drafts only a product’s top five capabilities, and leaves a workflow that dropped out', () => {
    const product = first.products.find(({ key }) => key === 'mailer')!;
    const sendEmailCapability = product.capabilities.find(
      ({ key }) => key === 'send-email',
    )!;
    // Seven capabilities with operations; send-email is the least important.
    const extra = [4, 4, 3, 3, 2, 1].map((level, index) => ({
      key: `capability-${index}`,
      facts: {
        ...sendEmailCapability.facts,
        importance: [
          { ...sendEmailCapability.facts.operation![0]!, value: { level } },
        ],
      },
    }));
    const snapshot = {
      ...first,
      products: first.products.map((each) =>
        each === product
          ? { ...each, capabilities: [...each.capabilities, ...extra] }
          : each,
      ),
    };
    const changed = refresh((facts) =>
      facts.map((each) =>
        each.id === MAILER_FACT.sendApi
          ? { ...each, value: { op: 'POST /emails/send' } }
          : each,
      ),
    );

    expect(
      diffVault({ snapshot, workflows: [] }).toDraft.map(
        ({ capabilityKey }) => capabilityKey,
      ),
    ).toEqual([
      'capability-0',
      'capability-1',
      'capability-2',
      'capability-3',
      'capability-4',
    ]);
    expect(
      diffVault({
        snapshot: {
          ...changed,
          products: changed.products.map((each) =>
            each.key === 'mailer'
              ? { ...each, capabilities: [...each.capabilities, ...extra] }
              : each,
          ),
        },
        workflows: [sendEmail],
      }).toDraft.map(({ capabilityKey }) => capabilityKey),
    ).not.toContain('send-email');
  });
});

describe('diffVault, more', () => {
  it('drafts a workflow again when the host its requests were read from changed', () => {
    const next = refresh((facts) =>
      facts.map((each) =>
        each.id === MAILER_FACT.apiHost
          ? { ...each, value: { host: 'api.mailer.example' } }
          : each,
      ),
    );

    expect(
      diffVault({ snapshot: next, workflows: [sendEmail] }).toDraft,
    ).toMatchObject([
      { capabilityKey: 'send-email', changedFacts: [MAILER_FACT.apiHost] },
    ]);
  });

  // Fails if someone drafts a product with no operation and no documented
  // step the agent can take from its jobs alone again (option A, 2026-11-08,
  // reversed 2026-11-16): Buildrunner's captured steps with only the ones a
  // person must do left, and an app host that used to be its step.
  it('drafts nothing for a product with no operation and no agent step, even with an app host', () => {
    const captured = buildrunnerSnapshot();
    const snapshot = {
      ...captured,
      products: captured.products.map((product) => ({
        ...product,
        // Its app host, so a step has something to match (a product with
        // none is not drafted: see below).
        surfaces: [
          ...product.surfaces,
          {
            kind: 'web_app' as const,
            key: 'app.buildrunner.test',
            facts: {
              host: [
                {
                  id: '01a1bd9a-0000-7000-8000-00000000a001',
                  status: 'accepted' as const,
                  value: { host: 'app.buildrunner.test' },
                },
              ],
            },
          },
        ],
        capabilities: product.capabilities.map((capability) => ({
          ...capability,
          facts: {
            ...capability.facts,
            documented_step: (capability.facts.documented_step ?? []).filter(
              ({ value }) => value.needs_person,
            ),
          },
        })),
      })),
    };

    const diff = diffVault({ snapshot, workflows: [] });
    expect(diff.toDraft).toEqual([]);
    expect(diff.noOperationsKnown).toContainEqual({
      productKey: BUILDRUNNER.product.key,
      capabilityKey: BUILDRUNNER.switchRunners.key,
    });
  });
});

describe('diffVault, signed requests', () => {
  // Synthetic: the captured Dbcloud document's auth is a Bearer token.
  const withScheme = (scheme: string) =>
    dbcloudSnapshot(
      dbcloudFacts().map((each) =>
        each.id === DBCLOUD_FACT.apiAuth
          ? { ...each, value: { scheme } }
          : each,
      ),
    );
  const bearer = 'Bearer';
  const signed = 'HMAC-SHA256 request signature';
  const createProject = (seeds: boolean, readBack: boolean) => ({
    title: 'Create a project',
    steps: [
      { title: 'Create the project', facts: [DBCLOUD_FACT.createOperation] },
    ],
    results: [
      {
        title: 'A project was created',
        confirmsStep: 1,
        confirmedBy: DBCLOUD_FACT.createOperation,
        readBack: readBack ? DBCLOUD_FACT.listOperation : null,
        repoFile: null,
      },
    ],
    seeds: seeds
      ? [
          {
            operation: DBCLOUD_FACT.createOperation,
            bodyJson: '{"name":"seed"}',
          },
        ]
      : [],
    starter: 'nextjs',
    personFirst: [],
    overlayFiles: [],
  });

  it.each([
    ['a kept seed, when the API starts signing', bearer, signed, true, false],
    [
      'a dropped state read, when the API stops signing',
      signed,
      bearer,
      false,
      true,
    ],
  ])('drafts again for %s', (_name, before, after, seeds, readBack) => {
    const basis = withScheme(before);
    const { content: written } = buildWorkflowContent(
      basis,
      createProject(seeds, readBack),
    );
    const content = readWorkflowContent(written);

    expect(
      diffVault({
        snapshot: withScheme(after),
        workflows: [
          {
            workflowId: '01a1a517-edb6-7b77-8b3a-4e69cb9b1002',
            productKey: 'management-api',
            capabilityKey: 'create-project',
            archived: false,
            basis: { content, snapshot: basis },
          },
        ],
      }).toDraft.filter(
        ({ capabilityKey }) => capabilityKey === 'create-project',
      ),
    ).toMatchObject([
      {
        capabilityKey: 'create-project',
        changedFacts: [DBCLOUD_FACT.apiAuth],
      },
    ]);
  });

  // Fails if someone stops citing a seed's capability operation: the seed
  // names the API's description of it, so a changed operation that no step
  // names, under an unchanged description, would keep the old setup request.
  it("drafts again when a seed's operation changes and no step names it", () => {
    const basis = dbcloudSnapshot();
    const { content: written } = buildWorkflowContent(basis, {
      ...createProject(true, false),
      steps: [
        { title: 'List the projects', facts: [DBCLOUD_FACT.listOperation] },
      ],
      results: [
        {
          title: 'The projects were listed',
          confirmsStep: 1,
          confirmedBy: DBCLOUD_FACT.listOperation,
          readBack: null,
          repoFile: null,
        },
      ],
    });
    const content = readWorkflowContent(written);
    const next = dbcloudSnapshot(
      dbcloudFacts().map((each) =>
        each.id === DBCLOUD_FACT.createOperation
          ? { ...each, value: { op: 'POST  /v1/projects' } }
          : each,
      ),
    );

    expect(
      diffVault({
        snapshot: next,
        workflows: [
          {
            workflowId: '01a1a517-edb6-7b77-8b3a-4e69cb9b1003',
            productKey: 'management-api',
            capabilityKey: 'create-project',
            archived: false,
            basis: { content, snapshot: basis },
          },
        ],
      }).toDraft.filter(
        ({ capabilityKey }) => capabilityKey === 'create-project',
      ),
    ).toMatchObject([
      {
        capabilityKey: 'create-project',
        changedFacts: [DBCLOUD_FACT.createOperation],
      },
    ]);
  });

  it('drafts again when the read-back response comes to say when an item was created', () => {
    // Synthetic: the captured list response does carry created_at.
    const basis = dbcloudSnapshot(
      dbcloudFacts().map((each) =>
        each.id === DBCLOUD_FACT.listDescription
          ? {
              ...each,
              value: {
                method: 'GET',
                path: '/v1/projects',
                responses: {
                  '200': {
                    type: 'array',
                    items: { type: 'object', properties: { id: {} } },
                  },
                },
              },
            }
          : each,
      ),
    );
    const { content: written } = buildWorkflowContent(
      basis,
      createProject(false, true),
    );
    const content = readWorkflowContent(written);

    expect(content.results[0]?.signals.map(({ kind }) => kind)).not.toContain(
      'state_read',
    );
    expect(
      diffVault({
        snapshot: dbcloudSnapshot(),
        workflows: [
          {
            workflowId: '01a1a517-edb6-7b77-8b3a-4e69cb9b1002',
            productKey: 'management-api',
            capabilityKey: 'create-project',
            archived: false,
            basis: { content, snapshot: basis },
          },
        ],
      }).toDraft.filter(
        ({ capabilityKey }) => capabilityKey === 'create-project',
      ),
    ).toMatchObject([{ changedFacts: [DBCLOUD_FACT.listDescription] }]);
  });
});

describe('a top job no draft could match a step for', () => {
  // Buildrunner's vault from the local chain of 2026-11-08, trimmed to two
  // products, without the five provider packages nothing linked back (since
  // dropped by the verifier). [code]forge's only surface is a docs page,
  // so every draft of its jobs was refused three times (90 refusals on
  // Buildrunner). Fails if someone sends those jobs to the model again.
  const snapshot = readBrandVaultSnapshot(
    JSON.parse(
      readFileSync(
        new URL(
          '../../fixtures/brand-vaults/buildrunner-snapshot-local-chain.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ),
  );
  const diff = diffVault({ snapshot, workflows: [] });

  it('drafts none of its jobs, and lists them as no operations known', () => {
    // Its one documented step, on app.buildrunner.test/sessions/new, needs a
    // person, so the background-agent job was drafted only from the job
    // alone before 2026-11-16.
    expect(
      diff.toDraft.filter(({ productKey }) => productKey === 'codeforge'),
    ).toEqual([]);
    expect(
      diff.noOperationsKnown
        .filter(({ productKey }) => productKey === 'codeforge')
        .map(({ capabilityKey }) => capabilityKey)
        .sort(),
    ).toEqual([
      'connect-external-mcp-servers-to-debug-production-systems-and-add-context',
      'define-machines-so-tests-run-before-a-pr-is-opened',
      'delegate-coding-tasks-to-a-background-agent-that-keeps-running-after-you-close-your-laptop',
      'understand-pricing-and-control-spend',
      'verify-code-changes-with-visual-evidence-using-proof',
    ]);
  });
});

describe('a job whose only documented step gives no match', () => {
  // Fails if someone counts a surface's binary, package, MCP server or host
  // as a step to draft from again: ParcelBox's job left with only its
  // `export PARCELBOX_API_KEY=…` step, beside the `parcelbox` binary, used to be
  // sent to the model, whose draft could only cite the binary alone.
  it('is not drafted, and is listed as having no sourced step', () => {
    const captured = parcelboxSnapshot();
    const snapshot = {
      ...captured,
      products: captured.products.map((product) => ({
        ...product,
        capabilities: product.capabilities.map((capability) => ({
          ...capability,
          facts: {
            ...capability.facts,
            documented_step: (capability.facts.documented_step ?? []).filter(
              ({ id }) => id === PARCELBOX_FACT.setKey,
            ),
          },
        })),
      })),
    };

    expect(diffVault({ snapshot, workflows: [] })).toMatchObject({
      toDraft: [],
      undrafted: [
        {
          productKey: PARCELBOX.product.key,
          capabilityKey: PARCELBOX.transfer.key,
          reason: 'no_sourced_step',
        },
      ],
    });
  });
});
