import { Pencil } from 'lucide-react';

import { cn } from '../lib/utils';

function VaultFieldRow({
  label,
  value,
  onEdit,
  className,
}: {
  label: string;
  value: string;
  onEdit?: () => void;
  className?: string | undefined;
}) {
  return (
    <div
      data-slot="vault-field-row"
      className={cn(
        'flex w-full items-start gap-4 border-t border-border px-5 py-[18px]',
        className,
      )}
    >
      <span className="w-[100px] shrink-0 text-xs leading-4 text-muted-foreground">
        {label}
      </span>
      <span className="min-w-0 flex-1 text-sm leading-5 text-foreground">
        {value}
      </span>
      {onEdit ? (
        <button
          type="button"
          aria-label={`Edit ${label}`}
          className="shrink-0 rounded text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onEdit}
        >
          <Pencil className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

export { VaultFieldRow };
