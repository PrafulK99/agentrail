'use client';
import type { ScenarioKind } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { useAllTags } from '../../api/tags/queries';
import { workflowCopy as copy } from './copy';

/** Whether the scenario's text mentions the brand, with "Head-to-head" beside it for one. */
export function BrandMention({ kind }: { kind: ScenarioKind }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge variant={kind === 'not_named' ? 'neutral' : 'accent'}>
        {kind === 'not_named' ? copy.brandNotMentioned : copy.brandMentioned}
      </Badge>
      {kind === 'head_to_head' ? (
        <Badge variant="neutral">{copy.kinds.head_to_head}</Badge>
      ) : null}
    </span>
  );
}

/** The scenario's tags by name, in the workspace's live tags. */
export function TagNames({
  ids,
  presentation = 'badges',
}: {
  ids: readonly string[];
  presentation?: 'badges' | 'metadata';
}) {
  const tags = useAllTags();
  const named = ids.flatMap((id) => {
    const tag = tags.data?.find((each) => each.id === id);
    return tag === undefined ? [] : [tag];
  });
  if (named.length === 0) return null;
  if (presentation === 'metadata') {
    return <> · {named.map((tag) => tag.name).join(' · ')}</>;
  }
  return (
    <span className="inline-flex flex-wrap gap-1">
      {named.map((tag) => (
        <Badge key={tag.id} variant="neutral">
          {tag.name}
        </Badge>
      ))}
    </span>
  );
}
