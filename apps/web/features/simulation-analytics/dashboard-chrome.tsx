'use client';

import type { ReactNode } from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@agentrail/ui/components/card';
import { Delta } from '@agentrail/ui/components/delta';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { analyticsCopy as copy } from './copy';

export function KpiCard({
  label,
  hint,
  value,
  delta,
  detail,
  action,
}: {
  label: string;
  hint: string;
  value: string;
  delta: number | null;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-1 pt-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          {label}
          <InfoTip label={hint}>{hint}</InfoTip>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold tabular-nums">{value}</span>
          <DeltaBadge points={delta} />
        </div>
        {delta === null ? null : (
          <p className="text-xs text-muted-foreground">
            {copy.preference.board.vsPrior}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{detail}</p>
        {action}
      </CardContent>
    </Card>
  );
}

function DeltaBadge({ points }: { points: number | null }) {
  if (points === null || points === 0) return null;
  return (
    <Delta
      tone={points > 0 ? 'positive' : 'negative'}
      value={copy.preference.board.points(points)}
    />
  );
}

export function Panel({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string | undefined;
  action?: ReactNode | undefined;
  children: ReactNode;
}) {
  return (
    <Card size="sm" className="shrink-0">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {action ? <div className="ml-auto">{action}</div> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">{children}</CardContent>
    </Card>
  );
}
