import { randomUUID } from 'node:crypto';

import { manualTestCredentialCreateRequestSchema } from '@agentrail/contracts';
import { expect, it } from 'vitest';

import { encryptToken } from '../../src/modules/integrations/token-cipher.js';
import { insertManualCredential } from '../../src/modules/simulation-credentials/repository.js';
import {
  AssignmentBuildError,
  buildAssignments,
  type ClaimedRun,
} from '../../src/modules/simulations/assignment-building.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// This test fails if someone bypasses applyManualTestCredentials in buildAssignments
// or drops multi-host proxy.keySwaps propagation.
it('delivers stored workspace manual keys to product runs only', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const { organization, workspace, user } =
      await insertActiveOrganizationGraph(db);
    const testCredentialKey = Buffer.alloc(32, 7);
    const hostedSecret = 'test-ledgerline-proxy-secret';
    const secondaryHostedSecret = 'test-ledgerline-secondary-proxy-secret';
    const rawSecret = 'test-ledgerline-environment-secret';

    const credentials = [
      manualTestCredentialCreateRequestSchema.parse({
        name: 'Ledgerline API',
        envVar: 'LEDGERLINE_API_KEY',
        targetHosts: ['https://API.EXAMPLE.COM:443/v1', 'api.example.com'],
        secret: hostedSecret,
      }),
      manualTestCredentialCreateRequestSchema.parse({
        name: 'Ledgerline Webhook API',
        envVar: 'LEDGERLINE_WEBHOOK_KEY',
        targetHosts: ['https://HOOKS.EXAMPLE.COM/v1'],
        secret: secondaryHostedSecret,
      }),
      manualTestCredentialCreateRequestSchema.parse({
        name: 'Ledgerline CLI',
        envVar: 'LEDGERLINE_CLI_KEY',
        secret: rawSecret,
      }),
    ];
    for (const { secret, ...credential } of credentials) {
      const id = randomUUID();
      await insertManualCredential(db, {
        ...credential,
        id,
        orgId: organization.id,
        workspaceId: workspace.id,
        createdBy: user.id,
        now: new Date('2026-12-01T10:00:00Z'),
        secret: encryptToken(secret, testCredentialKey, id),
      });
    }

    const product: ClaimedRun = {
      token: 'test-product-run-token',
      personaBaseUrl: 'https://persona.example.com',
      run: {
        id: randomUUID(),
        org_id: organization.id,
        workspace_id: workspace.id,
        prompt_text: 'List Ledgerline invoices.',
        agent_id: randomUUID(),
        agent_image_digest: `sha256:${'a'.repeat(64)}`,
        provider: 'anthropic',
        model: 'claude-opus-5',
        prepared_image_reference: null,
        prepared_image_digest: null,
        repository_commit: null,
        time_budget_seconds: 60,
        run_kind: 'scenario',
        workflow_version_id: null,
        brand_vault_version_id: null,
        product_key: 'https://ledgerline.example.com',
        mcp_setting: 'found',
        key_placement: null,
        target_surface: null,
        byok_provider_credential_id: null,
        test_id: null,
        test_side: null,
        browser_setup: null,
      },
    };
    const baseline: ClaimedRun = {
      ...product,
      token: 'test-baseline-run-token',
      run: {
        ...product.run,
        id: randomUUID(),
        run_kind: 'baseline',
        product_key: null,
      },
    };

    const results = await buildAssignments(
      { database: db, snapshots: undefined, testCredentialKey },
      [product, baseline],
    );

    const built = results.get(product.run.id);
    if (built instanceof AssignmentBuildError) throw built;
    if (built === undefined) throw new Error('Missing product assignment.');
    expect(built.keyEnvironment['LEDGERLINE_CLI_KEY']).toBe(rawSecret);
    const placeholder = built.keyEnvironment['LEDGERLINE_API_KEY'];
    const secondaryPlaceholder = built.keyEnvironment['LEDGERLINE_WEBHOOK_KEY'];
    expect(typeof placeholder).toBe('string');
    expect(placeholder).not.toBe(hostedSecret);
    expect(typeof secondaryPlaceholder).toBe('string');
    expect(secondaryPlaceholder).not.toBe(secondaryHostedSecret);
    const expectedSwaps = [
      {
        placeholder,
        value: hostedSecret,
        hosts: ['api.example.com'],
      },
      {
        placeholder: secondaryPlaceholder,
        value: secondaryHostedSecret,
        hosts: ['hooks.example.com'],
      },
    ];
    expect(expectedSwaps).toContainEqual(built.proxy.keySwap);
    expect(built.proxy.keySwaps).toEqual(expect.arrayContaining(expectedSwaps));
    expect(built.proxy.keySwaps).toHaveLength(2);
    expect(built.proxy.productHosts).toEqual(
      expect.arrayContaining(['api.example.com', 'hooks.example.com']),
    );
    expect(built.secretValues).toEqual(
      expect.arrayContaining([hostedSecret, secondaryHostedSecret, rawSecret]),
    );

    const bare = results.get(baseline.run.id);
    if (bare instanceof AssignmentBuildError) throw bare;
    if (bare === undefined) throw new Error('Missing baseline assignment.');
    expect(bare.keyEnvironment).toEqual({});
    expect(bare.proxy.keySwap).toBeUndefined();
    expect(bare.proxy.keySwaps).toBeUndefined();
    expect(bare.secretValues).toEqual([baseline.token]);
  });
});
