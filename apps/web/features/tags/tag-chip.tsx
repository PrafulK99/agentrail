import { TagChip as TagMark } from '@agentrail/ui/components/tag-chip';
import { splitTagName } from './model';
import { tagTone, type TagSwatch, type TagTone } from './tag-tone';

export function TagChip({
  label,
  tone,
  preview = false,
  group,
  className,
}: {
  label: string;
  tone: TagTone | TagSwatch;
  preview?: boolean | undefined;
  group?: string | undefined;
  className?: string | undefined;
}) {
  return (
    <TagMark tone={tone} className={className}>
      {preview ? (
        <>
          <span className="font-normal opacity-70">{group}: </span>
          {label}
        </>
      ) : (
        label
      )}
    </TagMark>
  );
}

/** A tag named the way the Tags page colors it: the slug picks the tone. */
export function TagName({
  name,
  slug,
  className,
}: {
  name: string;
  slug: string;
  className?: string | undefined;
}) {
  const parts = splitTagName(name);
  return (
    <TagChip
      label={parts.label}
      tone={tagTone(slug)}
      className={className}
      {...(parts.group === undefined
        ? {}
        : { preview: true, group: parts.group })}
    />
  );
}
