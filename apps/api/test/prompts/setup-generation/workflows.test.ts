import { describe, expect, it } from 'vitest';

import {
  workflowAnswerSchema,
  workflowMessages,
  type WorkflowRequestInput,
} from '../../../src/prompts/setup-generation/workflows.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  DBCLOUD_FACT,
  dbcloudSnapshot,
  vaultFact,
  vaultFactId,
} from '../../support/brand-vault-snapshots.js';

/** The question's data, from `<vault>` on: the end of the developer message. */
function workflowRequest(input: WorkflowRequestInput): string {
  const { system } = workflowMessages(input);
  return system.slice(system.indexOf('<vault>\n'));
}

describe('the workflow question', () => {
  // Fails if someone sends the whole product again: on Mailer's first fill
  // that was 1,593 capabilities and an OpenAPI document, 1.7 million
  // characters for one call.
  it('sends the capability being drafted and only the API operations it names', () => {
    // Synthetic: a second capability, and the OpenAPI operations for both.
    const domains = { kind: 'capability', key: 'add-a-domain' } as const;
    const snapshot = mailerSnapshot(
      [
        ...mailerFacts(),
        vaultFact(
          vaultFactId(0x500),
          domains,
          'belongs_to',
          {},
          MAILER.product,
        ),
        vaultFact(vaultFactId(0x501), domains, 'job', { text: 'Add a domain' }),
        vaultFact(
          vaultFactId(0x502),
          domains,
          'operation',
          { op: 'POST /domains' },
          MAILER.api,
        ),
        vaultFact(vaultFactId(0x503), MAILER.api, 'api_operation', {
          method: 'POST',
          path: '/emails',
          responses: {},
        }),
        vaultFact(vaultFactId(0x504), MAILER.api, 'api_operation', {
          method: 'POST',
          path: '/domains',
          responses: {},
        }),
      ],
      [{ id: vaultFactId(0x505), ...domains }],
    );

    const request = workflowRequest({
      snapshot,
      productKey: 'mailer',
      capabilityKey: 'send-email',
      starters: [],
      problems: [],
    });

    expect(request).toContain(MAILER_FACT.sendApi);
    expect(request).toContain(vaultFactId(0x503));
    expect(request).not.toContain('add-a-domain');
    expect(request).not.toContain(vaultFactId(0x504));
    // The surfaces the steps can be any touch of stay.
    expect(request).toContain(MAILER_FACT.sdkPackage);
  });

  // Fails if someone keeps only the drafted capability's operations again:
  // Dbcloud reads a created project back through list-projects, and the
  // model can only name a read-back it is shown.
  it("sends the product's read operations, for a result's read-back", () => {
    const request = workflowRequest({
      snapshot: dbcloudSnapshot(),
      productKey: 'management-api',
      capabilityKey: 'create-project',
      starters: [],
      problems: [],
    });

    expect(request).toContain(DBCLOUD_FACT.listOperation);
    expect(request).toContain(DBCLOUD_FACT.listDescription);
  });

  // Fails if someone sends every read-back's response schema, or every
  // command the CLI has, again: parcelbox-sh.test's draft requests carried all 70
  // GET operations' schemas and 78 commands, 389k characters and $0.40 a
  // call, for jobs that use two of each.
  it('sends a read-back without its schema, and only the commands the steps name', () => {
    const vault = (request: string) =>
      JSON.parse(
        request.slice('<vault>\n'.length, request.indexOf('</vault>')),
      ) as {
        company: {
          surfaces: {
            facts: Record<
              string,
              { id: string; value: { responses?: unknown; command?: string } }[]
            >;
          }[];
        };
        product: {
          surfaces: {
            facts: Record<
              string,
              { id: string; value: { responses?: unknown; command?: string } }[]
            >;
          }[];
        };
      };
    const facts = (request: string, attribute: string) => {
      const sent = vault(request);
      return [...sent.company.surfaces, ...sent.product.surfaces].flatMap(
        ({ facts }) => facts[attribute] ?? [],
      );
    };

    const dbcloud = workflowRequest({
      snapshot: dbcloudSnapshot(),
      productKey: 'management-api',
      capabilityKey: 'create-project',
      starters: [],
      problems: [],
    });
    expect(
      facts(dbcloud, 'api_operation').find(
        ({ id }) => id === DBCLOUD_FACT.listDescription,
      )?.value.responses,
    ).toEqual({});

    // Synthetic: Mailer's CLI with two commands; the job's documented step
    // runs one of them.
    const cli = { kind: 'cli', key: 'npm:mailer-cli' } as const;
    const mailer = workflowRequest({
      snapshot: mailerSnapshot([
        ...mailerFacts(),
        vaultFact(vaultFactId(0x600), cli, 'belongs_to', {}, MAILER.product),
        vaultFact(vaultFactId(0x601), cli, 'cli_command', {
          command: 'mailer emails send',
        }),
        vaultFact(vaultFactId(0x602), cli, 'cli_command', {
          command: 'mailer domains add',
        }),
        vaultFact(
          vaultFactId(0x603),
          { kind: 'capability', key: 'send-email' },
          'documented_step',
          {
            kind: 'cli_command',
            order: 1,
            action: 'mailer emails send --from you@example.com',
            surface: 'Mailer CLI',
            needs_person: false,
          },
        ),
      ]),
      productKey: 'mailer',
      capabilityKey: 'send-email',
      starters: [],
      problems: [],
    });
    expect(
      facts(mailer, 'cli_command').map(({ value }) => value.command),
    ).toEqual(['mailer emails send']);
  });

  // context.dev's scrape-a-url-to-markdown (ctx2, 2026-11-09): its docs give
  // only "Get API key", and the product's POST /web/scrape does the job.
  // Fails if someone drafts such a job without its product's operations: the
  // model then has nothing the agent can do to name.
  it("sends a job whose steps name no operation its product's operations", () => {
    const job = {
      kind: 'capability',
      key: 'send-a-transactional-email',
    } as const;
    const vault = (request: string) =>
      JSON.parse(
        request.slice('<vault>\n'.length, request.indexOf('</vault>')),
      ) as {
        product: { productOperations?: { id: string }[] };
      };
    const request = workflowRequest({
      snapshot: mailerSnapshot(
        [
          ...mailerFacts(),
          vaultFact(vaultFactId(0x700), job, 'belongs_to', {}, MAILER.product),
          vaultFact(vaultFactId(0x701), job, 'job', {
            text: 'Send a transactional email',
          }),
          vaultFact(vaultFactId(0x702), job, 'documented_step', {
            kind: 'ui_action',
            order: 1,
            action: 'Get API key',
            surface: 'https://mailer.test/signup',
            needs_person: true,
          }),
        ],
        [{ id: vaultFactId(0x703), ...job }],
      ),
      productKey: 'mailer',
      capabilityKey: 'send-a-transactional-email',
      starters: [],
      problems: [],
    });
    expect(
      vault(request).product.productOperations?.map(({ id }) => id),
    ).toContain(MAILER_FACT.sendApi);

    // A job with its own operation gets no list.
    const own = workflowRequest({
      snapshot: mailerSnapshot(),
      productKey: 'mailer',
      capabilityKey: 'send-email',
      starters: [],
      problems: [],
    });
    expect(vault(own).product.productOperations).toBeUndefined();
  });

  // Fails if someone adds a construct structured output refuses with HTTP
  // 400 (P1) and no adapter rewrites: a self-referencing definition
  // (z.json()), `propertyNames` (z.record()), integer bounds (z.int()), or
  // an open object.
  it('sends an answer schema structured output takes', () => {
    expect(JSON.stringify(workflowAnswerSchema())).not.toMatch(
      /"\$ref"|"\$defs"|"definitions"|"propertyNames"|"patternProperties"|"minimum"|"maximum"|"additionalProperties":\{/,
    );
  });

  // Fails if someone adds an optional field to the draft: strict structured
  // output needs every property required, so every workflow draft would be
  // refused with HTTP 400.
  it('sends a schema whose every property is required', () => {
    const objects: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node !== null && typeof node === 'object') {
        const object = node as Record<string, unknown>;
        if (object.type === 'object') objects.push(object);
        Object.values(object).forEach(walk);
      }
    };
    walk(workflowAnswerSchema());

    for (const object of objects)
      expect(object.required).toEqual(
        Object.keys(object.properties as Record<string, unknown>),
      );
  });
});
