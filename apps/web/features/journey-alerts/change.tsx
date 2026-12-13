import { Delta } from '@agentrail/ui/components/delta';
import { alertsCopy as copy } from './copy';
import type { Change as ChangeOf } from './model';

/**
 * A number's change against the previous period: "↑ from 2". More stopped
 * agents is bad news, more finished good, more started neither.
 */
export function Change({
  change,
  rising,
}: {
  change: ChangeOf;
  rising: 'positive' | 'negative' | 'neutral';
}) {
  if (change.direction === 'same')
    return <Delta value={copy.change.same} tone="neutral" />;
  const falling =
    rising === 'positive'
      ? 'negative'
      : rising === 'negative'
        ? 'positive'
        : 'neutral';
  return (
    <Delta
      value={copy.change[change.direction](change.previous)}
      tone={change.direction === 'up' ? rising : falling}
    />
  );
}
