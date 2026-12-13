'use client';

import { Plus } from 'lucide-react';
import type { ApiKeySummary } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableState,
} from '@agentrail/ui/components/table';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { dateTime } from '../executions/format';
import { apiKeysCopy as copy } from './copy';
import {
  deriveApiKeyStatus,
  formatKeyPrefix,
  type ApiKeyStatus,
} from './model';

const COLUMN_COUNT = 7;

const STATUS_TONE: Readonly<
  Record<ApiKeyStatus, 'success' | 'warning' | 'neutral'>
> = {
  active: 'success',
  expired: 'warning',
  revoked: 'neutral',
};

export function ApiKeysTable({
  items,
  loading,
  onCreate,
  onRevoke,
}: {
  items: readonly ApiKeySummary[];
  loading: boolean;
  onCreate: (trigger: HTMLButtonElement) => void;
  onRevoke: (apiKey: ApiKeySummary, trigger: HTMLButtonElement) => void;
}) {
  return (
    <TableFrame>
      <Table className="text-[13px]">
        <TableHeader>
          <TableRow>
            <TableHead className="h-9 text-xs font-normal">
              {copy.columns.name}
            </TableHead>
            <TableHead className="h-9 w-40 text-xs font-normal">
              {copy.columns.prefix}
            </TableHead>
            <TableHead className="h-9 text-xs font-normal">
              {copy.columns.permissions}
            </TableHead>
            <TableHead className="h-9 w-40 text-xs font-normal">
              {copy.columns.lastUsed}
            </TableHead>
            <TableHead className="h-9 w-40 text-xs font-normal">
              {copy.columns.expires}
            </TableHead>
            <TableHead className="h-9 w-28 text-xs font-normal">
              {copy.columns.status}
            </TableHead>
            <TableHead className="h-9 w-24 text-right text-xs font-normal">
              <span className="sr-only">{copy.columns.actions}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableState
              columns={COLUMN_COUNT}
              state="loading"
              title={copy.loading}
            />
          ) : items.length === 0 ? (
            <TableState
              columns={COLUMN_COUNT}
              state="empty"
              illustration={<RaccoonIllustration />}
              title={copy.emptyTitle}
              action={
                <Button
                  type="button"
                  size="sm"
                  onClick={(event) => onCreate(event.currentTarget)}
                >
                  <Plus aria-hidden="true" />
                  {copy.createButton}
                </Button>
              }
            />
          ) : (
            items.map((apiKey) => (
              <ApiKeyRow key={apiKey.id} apiKey={apiKey} onRevoke={onRevoke} />
            ))
          )}
        </TableBody>
      </Table>
    </TableFrame>
  );
}

function ApiKeyRow({
  apiKey,
  onRevoke,
}: {
  apiKey: ApiKeySummary;
  onRevoke: (apiKey: ApiKeySummary, trigger: HTMLButtonElement) => void;
}) {
  const status = deriveApiKeyStatus(apiKey);
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)]">
      <TableCell className="py-3.5 font-medium text-foreground">
        {apiKey.name}
      </TableCell>
      <TableCell className="py-3.5">
        <code className="font-mono text-xs text-muted-foreground">
          {formatKeyPrefix(apiKey.keyPrefix)}
        </code>
      </TableCell>
      <TableCell className="py-3.5">
        <div className="flex flex-wrap gap-1">
          {apiKey.permissions.map((permission) => (
            <Badge
              key={permission}
              variant="neutral"
              className="font-mono text-[11px]"
            >
              {permission}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell className="py-3.5 text-[13px] whitespace-nowrap text-muted-foreground">
        {apiKey.lastUsedAt !== null
          ? dateTime.format(new Date(apiKey.lastUsedAt))
          : copy.neverUsed}
      </TableCell>
      <TableCell className="py-3.5 text-[13px] whitespace-nowrap text-muted-foreground">
        {apiKey.expiresAt !== null
          ? dateTime.format(new Date(apiKey.expiresAt))
          : copy.neverExpires}
      </TableCell>
      <TableCell className="py-3.5">
        <StatusPill tone={STATUS_TONE[status]}>
          {copy.statuses[status]}
        </StatusPill>
      </TableCell>
      <TableCell className="py-3.5 text-right">
        {status === 'active' ? (
          <Button
            type="button"
            variant="danger"
            size="compact"
            aria-label={copy.revokeAria(apiKey.name)}
            onClick={(event) => onRevoke(apiKey, event.currentTarget)}
          >
            {copy.revoke}
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
