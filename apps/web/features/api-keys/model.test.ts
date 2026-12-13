import { describe, expect, it } from 'vitest';
import {
  API_KEY_PERMISSIONS,
  apiKeyCreateRequestSchema,
  type ApiKeySummary,
} from '@agentrail/contracts';
import {
  activeSettingsDestination,
  settingsNavigation,
} from '../../components/layout/settings-navigation';
import { routes } from '../../lib/routes';
import {
  computeExpiresAt,
  deriveApiKeyStatus,
  formatKeyPrefix,
  matchingPermissionPreset,
  permissionsForPreset,
  sortApiKeys,
  togglePermission,
  validateApiKeyDraft,
} from './model';

function makeKey(
  overrides: Partial<ApiKeySummary> & Pick<ApiKeySummary, 'id' | 'name'>,
): ApiKeySummary {
  return {
    keyPrefix: 'ar_live_7Kq2',
    permissions: ['workflows:read'],
    createdAt: '2026-12-01T12:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

describe('API key permission presets', () => {
  // Fails if someone alters the permissions bundled in a preset or forgets
  // one of the six API_KEY_PERMISSIONS in full_access.
  it('maps each preset to its exact permission set', () => {
    expect(permissionsForPreset('read_only')).toEqual([
      'workflows:read',
      'scenarios:read',
      'executions:read',
    ]);
    expect(permissionsForPreset('run_executions')).toEqual([
      'workflows:read',
      'scenarios:read',
      'executions:read',
      'executions:write',
    ]);
    expect(permissionsForPreset('full_access')).toEqual([
      ...API_KEY_PERMISSIONS,
    ]);
  });

  // Fails if someone matches presets by array order without normalizing or
  // treats a custom subset as a preset.
  it('matches presets regardless of order and reports custom subsets', () => {
    expect(
      matchingPermissionPreset([
        'executions:read',
        'workflows:read',
        'scenarios:read',
      ]),
    ).toBe('read_only');
    expect(
      matchingPermissionPreset([
        'executions:write',
        'executions:read',
        'scenarios:read',
        'workflows:read',
      ]),
    ).toBe('run_executions');
    expect(matchingPermissionPreset([...API_KEY_PERMISSIONS])).toBe(
      'full_access',
    );
    expect(
      matchingPermissionPreset(['workflows:read', 'workflows:write']),
    ).toBe('custom');
    expect(matchingPermissionPreset([])).toBe('custom');
  });

  // Fails if someone drops canonical ordering or duplicates permissions when
  // toggling individual checkboxes.
  it('toggles permissions in canonical order without duplicates', () => {
    const added = togglePermission(
      ['executions:read'],
      'workflows:write',
      true,
    );
    expect(added).toEqual(['workflows:write', 'executions:read']);

    const deduped = togglePermission(added, 'workflows:write', true);
    expect(deduped).toEqual(['workflows:write', 'executions:read']);

    const removed = togglePermission(deduped, 'workflows:write', false);
    expect(removed).toEqual(['executions:read']);
  });
});

describe('API key expiry calculation', () => {
  // Fails if someone sends a date for "never", uses the wrong day offset, or
  // produces a format rejected by apiKeyCreateRequestSchema.
  it('computes null for never and canonical ISO datetimes for 30d, 90d, and 1y', () => {
    const now = new Date('2026-12-03T12:00:00.000Z');
    expect(computeExpiresAt('never', now)).toBeNull();

    const thirty = computeExpiresAt('30d', now);
    const ninety = computeExpiresAt('90d', now);
    const year = computeExpiresAt('1y', now);

    expect(thirty).toBe('2027-01-02T12:00:00.000Z');
    expect(ninety).toBe('2027-03-03T12:00:00.000Z');
    expect(year).toBe('2027-12-03T12:00:00.000Z');

    for (const expiresAt of [thirty, ninety, year]) {
      expect(
        apiKeyCreateRequestSchema.safeParse({
          name: 'CI',
          permissions: ['executions:read'],
          expiresAt,
        }).success,
      ).toBe(true);
    }
  });
});

describe('API key status derivation and sorting', () => {
  const now = Date.parse('2026-12-03T12:00:00.000Z');

  // Fails if someone checks expiresAt before revokedAt or treats a key at its
  // exact expiry instant as still active.
  it('derives active, expired, and revoked with revoked taking precedence', () => {
    expect(deriveApiKeyStatus({ revokedAt: null, expiresAt: null }, now)).toBe(
      'active',
    );
    expect(
      deriveApiKeyStatus(
        { revokedAt: null, expiresAt: '2026-12-03T12:00:01.000Z' },
        now,
      ),
    ).toBe('active');
    expect(
      deriveApiKeyStatus(
        { revokedAt: null, expiresAt: '2026-12-03T12:00:00.000Z' },
        now,
      ),
    ).toBe('expired');
    expect(
      deriveApiKeyStatus(
        {
          revokedAt: '2026-12-02T00:00:00.000Z',
          expiresAt: '2026-12-01T00:00:00.000Z',
        },
        now,
      ),
    ).toBe('revoked');
  });

  // Fails if someone drops status grouping or reverses createdAt tie-breaking.
  it('orders active keys before expired before revoked, newest first within each group', () => {
    const olderActive = makeKey({
      id: '01950000-0000-7000-8000-000000000001',
      name: 'Older active',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const newerActive = makeKey({
      id: '01950000-0000-7000-8000-000000000002',
      name: 'Newer active',
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    const expired = makeKey({
      id: '01950000-0000-7000-8000-000000000003',
      name: 'Expired',
      createdAt: '2026-12-03T00:00:00.000Z',
      expiresAt: '2026-12-03T11:00:00.000Z',
    });
    const revoked = makeKey({
      id: '01950000-0000-7000-8000-000000000004',
      name: 'Revoked',
      createdAt: '2026-12-03T11:30:00.000Z',
      revokedAt: '2026-12-03T11:45:00.000Z',
    });

    const sorted = sortApiKeys(
      [revoked, olderActive, expired, newerActive],
      now,
    );
    expect(sorted.map((key) => key.name)).toEqual([
      'Newer active',
      'Older active',
      'Expired',
      'Revoked',
    ]);
  });
});

describe('API key formatting, validation, and settings route matching', () => {
  // Fails if someone omits the trailing ellipsis or appends a second one.
  it('formats key prefixes with a single trailing ellipsis', () => {
    expect(formatKeyPrefix('ar_live_7Kq2')).toBe('ar_live_7Kq2…');
    expect(formatKeyPrefix('ar_live_7Kq2…')).toBe('ar_live_7Kq2…');
  });

  // Fails if someone allows blank names, names over 120 chars, or empty permissions.
  it('validates API key draft name bounds and non-empty permissions', () => {
    expect(validateApiKeyDraft('   ', [])).toEqual({
      name: 'required',
      permissions: 'required',
    });
    expect(validateApiKeyDraft('a'.repeat(121), ['workflows:read'])).toEqual({
      name: 'too_long',
    });
    expect(validateApiKeyDraft('GitHub Actions', ['workflows:read'])).toEqual(
      {},
    );
  });

  // Fails if /account/api-keys is matched after /account in settings navigation.
  it('resolves /account/api-keys to the API keys settings destination', () => {
    expect(activeSettingsDestination(routes.apiKeys)).toBe(
      settingsNavigation.apiKeys,
    );
  });
});
