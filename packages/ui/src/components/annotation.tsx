import { cn } from '../lib/utils';

function AnnotationPin({
  number,
  className,
}: {
  number: number;
  className?: string | undefined;
}) {
  return (
    <span
      data-slot="annotation-pin"
      className={cn(
        'inline-flex size-[26px] shrink-0 items-center justify-center rounded-full border-2 border-card bg-primary font-[family-name:var(--font-chakra-petch)] text-xs leading-4 font-medium text-primary-foreground shadow-sm',
        className,
      )}
    >
      {number}
    </span>
  );
}

function AnnotationNote({
  number,
  title,
  description,
  className,
}: {
  number: number;
  title: string;
  description: string;
  className?: string | undefined;
}) {
  return (
    <div
      data-slot="annotation-note"
      className={cn('flex w-full max-w-[400px] items-start gap-3', className)}
    >
      <span className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-primary font-[family-name:var(--font-chakra-petch)] text-xs leading-4 font-medium text-primary-foreground">
        {number}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-5 font-semibold text-foreground">
          {title}
        </span>
        <span className="mt-1 block text-xs leading-[18px] text-muted-foreground">
          {description}
        </span>
      </span>
    </div>
  );
}

export { AnnotationNote, AnnotationPin };
