import { cn } from '../lib/utils';

const tones = {
  positive: 'text-[var(--tone-success-ink)]',
  negative: 'text-[var(--tone-error-ink)]',
  neutral: 'text-muted-foreground',
} as const;

function Delta({
  value,
  tone,
  className,
}: {
  value: string;
  tone: keyof typeof tones;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="delta"
      className={cn(
        'font-[family-name:var(--font-chakra-petch)] text-xs leading-[17px] font-semibold whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {value}
    </span>
  );
}

export { Delta };
