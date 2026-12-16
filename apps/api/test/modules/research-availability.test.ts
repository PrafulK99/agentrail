import type { DatabaseRuntime } from '@agentrail/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  accessContextService,
  type OrganizationAdminContext,
} from '../../src/access/access-context-service.js';
import { createOnboardingService } from '../../src/modules/onboarding/service.js';
import * as rows from '../../src/modules/onboarding/repository.js';
import * as vaultRows from '../../src/modules/brand-vaults/repository.js';
import { createBrandVaultService } from '../../src/modules/brand-vaults/service.js';

afterEach(() => vi.restoreAllMocks());

const admin = {
  orgId: 'org',
  role: 'admin',
  userId: 'admin',
} as OrganizationAdminContext;
const database = {
  transaction: () => ({
    execute: (run: (tx: unknown) => unknown) => run(database),
  }),
} as unknown as DatabaseRuntime['db'];
const accessContext = {
  ...accessContextService,
  shareLiveWorkspace: () =>
    Promise.resolve({ id: 'workspace', org_id: admin.orgId }),
};
beforeEach(() => {
  vi.spyOn(accessContext, 'requireOrganizationForMutation').mockResolvedValue(
    admin,
  );
});
const audits = { append: vi.fn() };

it('finishes setup without a research consumer or a notice about drafts', async () => {
  vi.spyOn(rows, 'lockOnboarding').mockResolvedValue(undefined);
  vi.spyOn(rows, 'findPlanTier').mockResolvedValue('custom');
  vi.spyOn(rows, 'insertOnboarding').mockImplementation((_, input) =>
    Promise.resolve({
      step: input.step,
      failure_code: null,
      notice_dismissed_at: input.noticeDismissedAt ?? null,
    } as rows.OnboardingRow),
  );
  const onboarding = createOnboardingService({
    database,
    accessContext,
    audits,
  });
  await expect(onboarding.advance(admin, 'workspace', {})).resolves.toEqual({
    step: 'done',
    failed: false,
    readyNotice: false,
  });
});

it('answers a stale retry without attributing a missing provider to the Free plan', async () => {
  vi.spyOn(rows, 'lockOnboarding').mockResolvedValue({
    step: 'researching',
    failure_code: 'unavailable',
  } as rows.OnboardingRow);
  const finish = vi.spyOn(rows, 'advanceOnboardingStep').mockResolvedValue({
    step: 'done',
    failure_code: null,
    notice_dismissed_at: new Date(),
  } as rows.OnboardingRow);
  const onboarding = createOnboardingService({
    database,
    accessContext,
    audits,
  });
  await expect(
    onboarding.advance(admin, 'workspace', { step: 'researching' }),
  ).resolves.toEqual({ step: 'done', failed: false, readyNotice: false });
  expect(finish).toHaveBeenCalledWith(
    database,
    expect.objectContaining({
      expectedStep: 'researching',
      nextStep: 'done',
      changedBy: null,
    }),
  );
  expect(audits.append).not.toHaveBeenCalledWith(
    database,
    expect.objectContaining({
      action: 'onboarding.finished_on_free_plan',
    }),
  );
});

it('refuses manual research before counting an unavailable run against the workspace', async () => {
  vi.spyOn(vaultRows, 'findPlanTier').mockResolvedValue('custom');
  const append = vi.fn();
  const vault = createBrandVaultService({
    database,
    accessContext,
    snapshots: undefined,
    research: undefined,
    reportFailure: vi.fn(),
    audits: { append },
  });
  await expect(vault.requestResearch(admin, 'workspace')).resolves.toEqual({
    kind: 'unavailable',
  });
  expect(append).not.toHaveBeenCalled();
});
