import { cn } from '../lib/utils';

// One file's unified patch, line by line: additions and removals take the
// pass and fail tints the badges use, hunk headers are muted, and everything
// else is shown as it is.
export function PatchView({
  patch,
  className,
}: {
  patch: string;
  className?: string;
}) {
  return (
    <pre
      className={cn(
        'max-h-[32rem] overflow-auto border bg-muted py-2 font-mono text-xs leading-relaxed',
        className,
      )}
    >
      {patch.split('\n').map((line, index) => (
        <span
          // Lines repeat, and the patch never reorders, so the position is
          // the line's identity.
          key={index}
          className={cn(
            'block px-3 whitespace-pre-wrap break-all',
            lineTone(line),
          )}
        >
          {line || ' '}
        </span>
      ))}
    </pre>
  );
}

// A change's added and removed line counts, in the tints its patch uses.
export function PatchLineCounts({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  return (
    <span className="font-mono text-xs">
      <span className="text-[var(--color-text-success)]">+{String(added)}</span>{' '}
      <span className="text-[var(--color-text-danger)]">
        −{String(removed)}
      </span>
    </span>
  );
}

function lineTone(line: string) {
  if (line.startsWith('@@')) return 'text-muted-foreground';
  if (line.startsWith('+') && !line.startsWith('+++'))
    return 'bg-[var(--color-bg-success)]/15 text-[var(--color-text-success)]';
  if (line.startsWith('-') && !line.startsWith('---'))
    return 'bg-[var(--color-bg-danger)]/15 text-[var(--color-text-danger)]';
  return undefined;
}
