import type { ReactNode } from 'react';
import { PagePanel } from './page-panel';

type ErrorStateProps = {
  title: string;
  description: string;
  actions: ReactNode;
  code?: string;
  illustration?: ReactNode;
};

export function ErrorState({
  title,
  description,
  actions,
  code,
  illustration,
}: ErrorStateProps) {
  return (
    <PagePanel
      title={title}
      description={description}
      footer={actions}
      leading={
        code || illustration ? (
          <div className="mb-3 flex flex-col items-start gap-3 text-muted-foreground">
            {illustration}
            {code ? (
              <p className="font-numeric text-xl font-semibold tabular-nums">
                {code}
              </p>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
