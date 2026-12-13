import type { ReactNode, Ref } from 'react';

export function PageHeader({
  title,
  description,
  actions,
  headingRef,
}: {
  title: ReactNode;
  description?: string;
  actions?: ReactNode;
  // For a page that returns focus to its heading, such as after a dialog
  // closes over a row that no longer exists.
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="text-xl font-semibold outline-none"
        >
          {title}
        </h1>
        {description ? (
          <p className="max-w-3xl text-[13px] text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
    </div>
  );
}
