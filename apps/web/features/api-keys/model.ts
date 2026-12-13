import {
  API_KEY_PERMISSIONS,
  apiKeyCreateRequestSchema,
  type ApiKeyPermission,
  type ApiKeySummary,
} from '@agentrail/contracts';

export const API_KEY_NAME_MAX_LENGTH = 120;

export const API_KEY_PERMISSION_PRESETS = [
  'read_only',
  'run_executions',
  'full_access',
] as const;

export type ApiKeyPermissionPreset =
  (typeof API_KEY_PERMISSION_PRESETS)[number];

const PRESET_PERMISSIONS: Readonly<
  Record<ApiKeyPermissionPreset, readonly ApiKeyPermission[]>
> = {
  read_only: ['workflows:read', 'scenarios:read', 'executions:read'],
  run_executions: [
    'workflows:read',
    'scenarios:read',
    'executions:read',
    'executions:write',
  ],
  full_access: API_KEY_PERMISSIONS,
};

export const API_KEY_EXPIRY_PRESETS = ['never', '30d', '90d', '1y'] as const;

export type ApiKeyExpiryPreset = (typeof API_KEY_EXPIRY_PRESETS)[number];

const EXPIRY_DAYS: Readonly<
  Record<Exclude<ApiKeyExpiryPreset, 'never'>, number>
> = {
  '30d': 30,
  '90d': 90,
  '1y': 365,
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type ApiKeyStatus = 'active' | 'expired' | 'revoked';

const STATUS_SORT_ORDER: Readonly<Record<ApiKeyStatus, number>> = {
  active: 0,
  expired: 1,
  revoked: 2,
};

export function isPermissionPreset(
  value: string,
): value is ApiKeyPermissionPreset {
  return (API_KEY_PERMISSION_PRESETS as readonly string[]).includes(value);
}

export function isExpiryPreset(value: string): value is ApiKeyExpiryPreset {
  return (API_KEY_EXPIRY_PRESETS as readonly string[]).includes(value);
}

export function permissionsForPreset(
  preset: ApiKeyPermissionPreset,
): ApiKeyPermission[] {
  return [...PRESET_PERMISSIONS[preset]];
}

export function canonicalizePermissions(
  permissions: readonly ApiKeyPermission[],
): ApiKeyPermission[] {
  const selected = new Set(permissions);
  return API_KEY_PERMISSIONS.filter((permission) => selected.has(permission));
}

export function togglePermission(
  permissions: readonly ApiKeyPermission[],
  permission: ApiKeyPermission,
  checked: boolean,
): ApiKeyPermission[] {
  const selected = new Set(permissions);
  if (checked) {
    selected.add(permission);
  } else {
    selected.delete(permission);
  }
  return API_KEY_PERMISSIONS.filter((item) => selected.has(item));
}

export function matchingPermissionPreset(
  permissions: readonly ApiKeyPermission[],
): ApiKeyPermissionPreset | 'custom' {
  const canonical = canonicalizePermissions(permissions);
  for (const preset of API_KEY_PERMISSION_PRESETS) {
    const target = PRESET_PERMISSIONS[preset];
    if (
      canonical.length === target.length &&
      canonical.every((permission, index) => permission === target[index])
    ) {
      return preset;
    }
  }
  return 'custom';
}

export function computeExpiresAt(
  preset: ApiKeyExpiryPreset,
  now: Date = new Date(),
): string | null {
  if (preset === 'never') return null;
  const days = EXPIRY_DAYS[preset];
  return new Date(now.getTime() + days * MS_PER_DAY).toISOString();
}

export function deriveApiKeyStatus(
  key: Pick<ApiKeySummary, 'revokedAt' | 'expiresAt'>,
  nowMs: number = Date.now(),
): ApiKeyStatus {
  if (key.revokedAt !== null) return 'revoked';
  if (key.expiresAt !== null && Date.parse(key.expiresAt) <= nowMs) {
    return 'expired';
  }
  return 'active';
}

export function formatKeyPrefix(keyPrefix: string): string {
  const trimmed = keyPrefix.trim();
  if (trimmed.endsWith('…')) return trimmed;
  return `${trimmed}…`;
}

export function sortApiKeys(
  items: readonly ApiKeySummary[],
  nowMs: number = Date.now(),
): ApiKeySummary[] {
  return [...items].sort((left, right) => {
    const statusDiff =
      STATUS_SORT_ORDER[deriveApiKeyStatus(left, nowMs)] -
      STATUS_SORT_ORDER[deriveApiKeyStatus(right, nowMs)];
    if (statusDiff !== 0) return statusDiff;
    return Date.parse(right.createdAt) - Date.parse(left.createdAt);
  });
}

export type ApiKeyDraftValidation = {
  name?: 'required' | 'too_long';
  permissions?: 'required';
};

export function validateApiKeyDraft(
  name: string,
  permissions: readonly ApiKeyPermission[],
): ApiKeyDraftValidation {
  const errors: ApiKeyDraftValidation = {};
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    errors.name = 'required';
  } else if (trimmed.length > API_KEY_NAME_MAX_LENGTH) {
    errors.name = 'too_long';
  }

  if (permissions.length === 0) {
    errors.permissions = 'required';
  }

  if (errors.name === undefined && errors.permissions === undefined) {
    const parsed = apiKeyCreateRequestSchema.safeParse({
      name: trimmed,
      permissions,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'name') {
          errors.name = issue.code === 'too_big' ? 'too_long' : 'required';
        } else if (issue.path[0] === 'permissions') {
          errors.permissions = 'required';
        }
      }
    }
  }

  return errors;
}
