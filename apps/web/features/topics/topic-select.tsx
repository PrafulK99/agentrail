'use client';

import type { Topic } from '@agentrail/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { topicCopy as copy } from './copy';

export function TopicSelectSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">{copy.loading}</span>
      <Skeleton aria-hidden="true" className="h-10 w-full" />
    </div>
  );
}

// Radix Select cannot hold an empty value, so "no topic" is its own item.
const NO_TOPIC = 'none';

export function TopicSelect({
  id,
  topics,
  value,
  onChange,
  allowNone,
  disabled,
  invalid,
  describedBy,
}: {
  id: string;
  topics: readonly Topic[];
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  allowNone: boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const selected = value === null ? (allowNone ? NO_TOPIC : '') : (value ?? '');
  return (
    <Select
      value={selected}
      disabled={disabled ?? false}
      onValueChange={(next) => onChange(next === NO_TOPIC ? null : next)}
    >
      <SelectTrigger
        id={id}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      >
        <SelectValue placeholder={copy.selectPlaceholder} />
      </SelectTrigger>
      <SelectContent>
        {allowNone ? (
          <SelectItem value={NO_TOPIC}>{copy.noTopic}</SelectItem>
        ) : null}
        {topics.map((topic) => (
          <SelectItem key={topic.id} value={topic.id}>
            {topic.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
