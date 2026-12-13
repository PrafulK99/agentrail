import { cn } from '../lib/utils';

function SetupTopicHeader({
  kicker,
  topic,
  description,
  count,
  className,
}: {
  kicker: string;
  topic: string;
  description: string;
  count: string;
  className?: string | undefined;
}) {
  return (
    <div
      data-slot="setup-topic-header"
      className={cn('flex w-full max-w-[434px] items-start gap-3', className)}
    >
      <div className="min-w-0 flex-1">
        <span className="block font-[family-name:var(--font-chakra-petch)] text-[10px] leading-3 font-medium tracking-[1.2px] text-muted-foreground uppercase">
          {kicker}
        </span>
        <span className="mt-[3px] block text-base leading-6 font-medium text-foreground">
          {topic}
        </span>
        <span className="mt-[3px] block text-xs leading-4 text-muted-foreground">
          {description}
        </span>
      </div>
      <span className="shrink-0 rounded-lg bg-[var(--badge-neutral-bg)] px-2 py-0.5 font-[family-name:var(--font-chakra-petch)] text-xs leading-4 font-medium text-[var(--color-text-muted-strong)]">
        {count}
      </span>
    </div>
  );
}

export { SetupTopicHeader };
