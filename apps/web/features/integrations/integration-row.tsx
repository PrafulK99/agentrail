import type { ReactNode, Ref } from 'react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { RequestError } from '../../components/feedback/request-error';

export function IntegrationRow({
  id,
  name,
  detail,
  icon,
  status,
  statusLabel,
  action,
  actionRef,
  error,
}: {
  id: string;
  name: string;
  detail: string;
  icon: ReactNode;
  status: 'connected' | 'paused' | 'idle' | 'unavailable';
  statusLabel: string;
  action?: {
    label: string;
    accessibleName: string;
    pending: boolean;
    disabled?: boolean;
    disabledReason?: string;
    onClick?: () => void;
  };
  actionRef?: Ref<HTMLButtonElement>;
  error?: unknown;
}) {
  const headingId = `integration-${id}`;
  return (
    <div className="flex w-full flex-col gap-3 self-stretch">
      <section
        aria-labelledby={headingId}
        className="flex min-h-[72px] w-full items-center gap-3 rounded-md border border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] px-[15px] py-[15px]"
      >
        <div
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-subtle)]"
        >
          {icon}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 id={headingId} className="text-sm leading-5 font-medium">
              {name}
            </h3>
            <Badge
              variant={
                status === 'connected'
                  ? 'success'
                  : status === 'paused'
                    ? 'warning'
                    : 'neutral'
              }
            >
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-current"
              />
              {statusLabel}
            </Badge>
          </div>
          <p className="truncate text-xs leading-[17px] text-muted-foreground">
            {detail}
          </p>
        </div>
        {action ? (
          <Button
            ref={actionRef}
            type="button"
            variant="secondary"
            className="shrink-0 px-[15px]"
            aria-label={action.accessibleName}
            disabled={action.pending || action.disabled}
            title={action.disabledReason}
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        ) : null}
      </section>
      {error ? <RequestError error={error} /> : null}
    </div>
  );
}
