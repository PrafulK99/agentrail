import type {
  BrandVaultSnapshot,
  SimulationSurface,
  SnapshotProduct,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import type { PairVersionRow } from '../../../src/modules/workflows/writing-repository.js';
import { jobGoneWorkflows } from '../../../src/modules/workflows/writing-service.js';

// Which generated workflows a full research run leaves without a place:
// Mailer's Emails line after a run that dropped "manage contacts", took
// "send an email" off the website, and kept "verify a domain" done nowhere
// (so on the surface most of the line's jobs are done on, its API).
const fact = <Value>(value: Value, entity?: { kind: string; key: string }) => ({
  id: crypto.randomUUID(),
  status: 'accepted' as const,
  value,
  ...(entity === undefined ? {} : { entity }),
});

const job = (key: string, doneOn: readonly SimulationSurface[]) => ({
  key,
  facts: {
    job: [fact({ text: key })],
    importance: [fact({ level: 4 })],
    done_on: doneOn.map((kind) =>
      fact({}, { kind, key: `mailer.test/${kind}` }),
    ),
  },
});

const snapshot = {
  schemaVersion: 2,
  company: { key: 'mailer', facts: {}, surfaces: [], capabilities: [] },
  products: [
    {
      key: 'emails',
      facts: { name: [fact({ text: 'Emails' })] },
      surfaces: [],
      capabilities: [
        job('emails/send-an-email', ['api', 'mcp_server']),
        job('emails/verify-a-domain', []),
        // A capability with no job fact is no job.
        { key: 'emails/webhooks', facts: {} },
      ],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    } as unknown as SnapshotProduct,
  ],
  competitors: [],
} as unknown as BrandVaultSnapshot;

let next = 0;
function workflow(
  capabilityKey: string | null,
  surface: SimulationSurface | null,
  options: {
    readonly productKey?: string;
    readonly byPerson?: boolean;
    readonly personVersion?: boolean;
    readonly archived?: boolean;
  } = {},
): PairVersionRow[] {
  next += 1;
  const workflowId = `workflow-${String(next)}`;
  const row = {
    workflowId,
    productKey: options.productKey ?? 'emails',
    capabilityKey,
    surface,
    archived: options.archived ?? false,
    byPerson: options.byPerson ?? false,
    versionId: `${workflowId}-v1`,
    version: 1,
    status: 'not_gated',
    basis: 'goal_only',
    content: {},
    createdBy: null,
  } satisfies PairVersionRow;
  return options.personVersion === true
    ? [
        row,
        {
          ...row,
          versionId: `${workflowId}-v2`,
          version: 2,
          basis: null,
          createdBy: 'user-1',
        },
      ]
    : [row];
}

describe('generated workflows whose job is gone', () => {
  // Fails if someone drops a case from the rule: archives a job still on
  // its surface (or a job done nowhere on its fallback surface), keeps one
  // whose job or surface is gone, or archives a person's workflow, a
  // generated one a person wrote a version of, getting started, or a
  // workflow from before workflows had a surface.
  it.each([
    [
      'a job still on its surface',
      workflow('emails/send-an-email', 'api'),
      false,
    ],
    [
      'a job that left the record',
      workflow('emails/manage-contacts', 'api'),
      true,
    ],
    [
      'a job no longer done on the surface',
      workflow('emails/send-an-email', 'website'),
      true,
    ],
    [
      'a job done nowhere, on its line’s surface',
      workflow('emails/verify-a-domain', 'api'),
      false,
    ],
    [
      'a job done nowhere, elsewhere',
      workflow('emails/verify-a-domain', 'website'),
      true,
    ],
    ['a capability with no job fact', workflow('emails/webhooks', 'api'), true],
    [
      'a line the vault no longer holds',
      workflow('audiences/send-a-broadcast', 'api', {
        productKey: 'audiences',
      }),
      true,
    ],
    [
      'a person’s workflow on a gone job',
      workflow('emails/manage-contacts', 'api', { byPerson: true }),
      false,
    ],
    [
      'a generated one a person wrote a version of',
      workflow('emails/manage-contacts', 'api', { personVersion: true }),
      false,
    ],
    [
      'getting started at no place',
      workflow('emails/getting-started', 'sign_up'),
      false,
    ],
    [
      'one from before workflows had a surface',
      workflow('emails/manage-contacts', null),
      false,
    ],
    [
      'one already archived',
      workflow('emails/manage-contacts', 'api', { archived: true }),
      false,
    ],
  ] as const)('%s', (_, rows, archived) => {
    expect(jobGoneWorkflows(snapshot, rows)).toEqual(
      archived ? [rows[0]?.workflowId] : [],
    );
  });
});
