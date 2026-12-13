import type { ApiKeyPermission } from '@agentrail/contracts';
import type {
  ApiKeyExpiryPreset,
  ApiKeyPermissionPreset,
  ApiKeyStatus,
} from './model';

export const apiKeysCopy = {
  title: 'API keys',
  description: (workspaceName: string) =>
    `Create and revoke workspace API keys for calling the Agentrail Customer API in ${workspaceName}.`,
  createButton: 'Create API key',
  adminOnly:
    'Only organization Admins can view, create, or revoke API keys for this workspace.',
  loading: 'Loading API keys…',
  loadFailed: 'API keys could not be loaded.',
  refreshFailed:
    'API keys could not be refreshed. Showing what was last loaded.',
  emptyTitle: 'No API keys yet',
  emptyDescription:
    'Create a key to let CI jobs or scripts call the Agentrail Customer API for this workspace.',
  columns: {
    name: 'Name',
    prefix: 'Key',
    permissions: 'Permissions',
    lastUsed: 'Last used',
    expires: 'Expires',
    status: 'Status',
    actions: 'Actions',
  },
  neverUsed: 'Never',
  neverExpires: 'Never',
  statuses: {
    active: 'Active',
    expired: 'Expired',
    revoked: 'Revoked',
  } satisfies Record<ApiKeyStatus, string>,
  revoke: 'Revoke',
  revokeAria: (name: string) => `Revoke API key ${name}`,
  revokeTitle: (name: string) => `Revoke “${name}”?`,
  revokeDescription:
    'Requests using this key will be refused immediately. Revoking cannot be undone; create a new key if you need access again.',
  revoking: 'Revoking…',
  revokedToast: (name: string) => `Revoked API key “${name}”.`,
  cancel: 'Cancel',
  createDialog: {
    title: 'Create API key',
    description: (workspaceName: string) =>
      `Scoped to ${workspaceName}. Permissions cannot be changed after the key is created.`,
    nameLabel: 'Name',
    namePlaceholder: 'e.g. GitHub Actions',
    nameHint: 'Use a name that identifies the script or CI job using this key.',
    nameRequired: 'Enter a name for this API key.',
    nameTooLong: 'Name must be 120 characters or fewer.',
    presetsLabel: 'Permission preset',
    presets: {
      read_only: 'Read-only',
      run_executions: 'Run executions',
      full_access: 'Full workspace API',
    } satisfies Record<ApiKeyPermissionPreset, string>,
    permissionsLabel: 'Permissions',
    permissionsRequired: 'Select at least one permission.',
    permissions: {
      'workflows:read': {
        label: 'workflows:read',
        hint: 'List and read workflows.',
      },
      'workflows:write': {
        label: 'workflows:write',
        hint: 'Create workflows.',
      },
      'scenarios:read': {
        label: 'scenarios:read',
        hint: 'List and read scenarios.',
      },
      'scenarios:write': {
        label: 'scenarios:write',
        hint: 'Create topics and scenarios.',
      },
      'executions:read': {
        label: 'executions:read',
        hint: 'List executions, results, and logs.',
      },
      'executions:write': {
        label: 'executions:write',
        hint: 'Launch new executions.',
      },
    } satisfies Record<ApiKeyPermission, { label: string; hint: string }>,
    expiryLabel: 'Expiration',
    expiryPresets: {
      never: 'Never',
      '30d': '30 days',
      '90d': '90 days',
      '1y': '1 year',
    } satisfies Record<ApiKeyExpiryPreset, string>,
    submit: 'Create API key',
    submitting: 'Creating…',
  },
  secretDialog: {
    title: 'Save your API key',
    description:
      'Copy this secret now and store it in your secrets manager or CI environment.',
    warningTitle: 'This secret will not be shown again',
    warningDescription:
      'Agentrail stores only a hash of this key. Once you close this dialog, you will need to create a new key if you lose it.',
    secretLabel: 'API key secret',
    copyButton: 'Copy key',
    copyLabels: {
      idle: 'Copy API key secret',
      copied: 'API key secret copied',
      failed: 'Could not copy API key secret',
    },
    summaryName: 'Name',
    summaryPermissions: 'Permissions',
    summaryExpires: 'Expires',
    done: 'Done',
  },
} as const;
