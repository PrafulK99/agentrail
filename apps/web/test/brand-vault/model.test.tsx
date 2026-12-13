import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AccessPaths } from '../../features/brand-vault/access';
import { rowValue } from '../../features/brand-vault/entity-block';
import {
  capabilityLabel,
  entityDescription,
  entityName,
  lineSentence,
  lineSurfaces,
  placeEntities,
  productCapabilities,
  type VaultEntity,
} from '../../features/brand-vault/model';

function apiEntity(id: string, url: string): VaultEntity {
  return {
    id,
    kind: 'api',
    domain: null,
    facts: [
      {
        id: `${id}-fact`,
        entityId: id,
        attribute: 'base_url',
        value: { url, environment: 'production' },
        linkedEntityId: null,
      },
    ],
  };
}

it('labels two unnamed APIs by their own host, never by id', () => {
  const production = apiEntity('api-1', 'https://api.mailer.test/');
  const staging = apiEntity('api-2', 'https://staging.mailer.test/');
  expect(entityName(production)).toBe('API api.mailer.test');
  expect(entityName(staging)).toBe('API staging.mailer.test');
  expect(entityName(production)).not.toBe(entityName(staging));
  expect(entityName(production)).not.toContain('api-1');
});

const capability: VaultEntity = {
  id: 'send-email',
  kind: 'capability',
  domain: null,
  facts: [
    {
      id: 'name',
      entityId: 'send-email',
      attribute: 'name',
      value: { text: 'Send email' },
      linkedEntityId: null,
    },
    {
      id: 'job',
      entityId: 'send-email',
      attribute: 'job',
      value: { text: 'Send a transactional email to a customer' },
      linkedEntityId: null,
    },
    {
      id: 'operation',
      entityId: 'send-email',
      attribute: 'operation',
      value: { op: 'POST /emails' },
      linkedEntityId: null,
    },
    {
      id: 'placement',
      entityId: 'send-email',
      attribute: 'belongs_to',
      value: {},
      linkedEntityId: 'api',
    },
  ],
};

// Fails if a job replaces the identifying operation, or unnamed operations
// collapse to the generic Capability label when a name is available.
it('keeps the operation or name separate from the capability job', () => {
  expect(capabilityLabel(capability)).toBe('POST /emails');
  expect(entityDescription(capability)).toBe(
    'Send a transactional email to a customer',
  );
  expect(
    capabilityLabel({
      ...capability,
      facts: capability.facts.filter((fact) => fact.attribute !== 'operation'),
    }),
  ).toBe('Send email');
});

// Fails if the explorer only looks at direct product children, losing
// capabilities that belong to the product's API or another surface.
it('includes capabilities nested under a product surface', () => {
  const product: VaultEntity = {
    id: 'product',
    kind: 'product',
    domain: null,
    facts: [],
  };
  const api: VaultEntity = {
    id: 'api',
    kind: 'api',
    domain: null,
    facts: [
      {
        id: 'api-placement',
        entityId: 'api',
        attribute: 'belongs_to',
        value: {},
        linkedEntityId: 'product',
      },
    ],
  };
  const page = placeEntities([product, api, capability]);
  const selected = page.products[0];
  if (!selected) throw new Error('Product fixture must be placed');
  expect(productCapabilities(selected).map(({ entity }) => entity.id)).toEqual([
    'send-email',
  ]);
});

function placed(id: string, kind: VaultEntity['kind'], owner?: string) {
  return {
    id,
    kind,
    domain: null,
    facts: [
      {
        id: `${id}-host`,
        entityId: id,
        attribute: 'host' as const,
        value: { host: `${id}.example.com` },
        linkedEntityId: null,
      },
      ...(owner
        ? [
            {
              id: `${id}-placement`,
              entityId: id,
              attribute: 'belongs_to' as const,
              value: {},
              linkedEntityId: owner,
            },
          ]
        : []),
    ],
  } satisfies VaultEntity;
}

// Fails if a product line lists only the surfaces placed on it: JobBoard'
// API, which research placed on the company, would vanish from its line
// while Mailer's, placed on each line, shows.
it('lists the company’s shared surfaces on every product line', () => {
  const page = placeEntities([
    placed('company', 'company'),
    placed('gigs', 'product', 'company'),
    placed('board', 'product', 'company'),
    placed('api', 'api', 'company'),
    placed('site', 'website', 'gigs'),
  ]);
  const [gigs, board] = page.products;
  if (!gigs || !board) throw new Error('Both product lines must be placed');
  expect(
    lineSurfaces(page, gigs)
      .map(({ entity }) => entity.id)
      .sort(),
  ).toEqual(['api', 'site']);
  expect(lineSurfaces(page, board).map(({ entity }) => entity.id)).toEqual([
    'api',
  ]);
});

// Fails if an operation's row goes back to printing its stored value, the
// response schema showing as a JSON blob on the page.
it('reads an API operation as its method and path', () => {
  expect(
    rowValue({
      id: 'operation',
      entityId: 'api',
      attribute: 'api_operation',
      value: {
        method: 'GET',
        path: '/api/gigs',
        responses: { '200': { type: 'object' } },
      },
      linkedEntityId: null,
    }),
  ).toBe('GET /api/gigs');
});

// Fails if the line's sentence reads common_use, which research no longer
// stores, instead of the category and need it does.
it('describes a product line from its category, need and audience', () => {
  expect(
    lineSentence({
      id: 'emails',
      kind: 'product',
      domain: null,
      facts: [
        {
          id: 'category',
          entityId: 'emails',
          attribute: 'category',
          value: {
            category: 'email API',
            need: 'send transactional and marketing emails programmatically',
          },
          linkedEntityId: null,
        },
        {
          id: 'audience',
          entityId: 'emails',
          attribute: 'audience',
          value: { text: 'developers' },
          linkedEntityId: null,
        },
      ],
    }),
  ).toBe(
    'Email API. For developers who need to send transactional and marketing emails programmatically.',
  );
});

// Fails if a category stored without its need goes back to reading as an
// empty need: the contract requires both, so the line must not describe
// itself from half a value.
it('refuses a stored category without its need', () => {
  expect(() =>
    lineSentence({
      id: 'emails',
      kind: 'product',
      domain: null,
      facts: [
        {
          id: 'category',
          entityId: 'emails',
          attribute: 'category',
          value: { category: 'email API' },
          linkedEntityId: null,
        },
      ],
    }),
  ).toThrow();
});

// Fails if an access step stored without its order goes back to showing as
// "step 0" (or one without its text as a blank line) on Mailer's Brand Vault.
it('refuses an access step stored without its order', () => {
  const markup = (value: VaultEntity['facts'][number]['value']) => {
    const path: VaultEntity = {
      id: 'api-key-path',
      kind: 'access_path',
      domain: null,
      facts: [
        {
          id: 'step',
          entityId: 'api-key-path',
          attribute: 'access_step',
          value,
          linkedEntityId: null,
        },
      ],
    };
    return renderToStaticMarkup(
      <AccessPaths
        blocks={[
          { entity: path, children: [], owner: undefined, placements: [] },
        ]}
        lines={[]}
        actions={{
          admin: false,
          pending: false,
          onEdit: vi.fn(),
          onDelete: vi.fn(),
          onSources: vi.fn(),
          onAdd: vi.fn(),
          onEditDomain: vi.fn(),
        }}
        onInspect={vi.fn()}
      />,
    );
  };
  expect(
    markup({ order: 1, text: 'Open API Keys', needs_person: false }),
  ).toContain('Open API Keys');
  expect(() =>
    markup({ text: 'Open API Keys', needs_person: false }),
  ).toThrow();
});
