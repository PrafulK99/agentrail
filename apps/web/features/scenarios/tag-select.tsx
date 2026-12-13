'use client';
import { useState } from 'react';
import type { Tag } from '@agentrail/contracts';
import { ChevronDown, X } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { Input } from '@agentrail/ui/components/input';
import { cn } from '@agentrail/ui/lib/utils';
import { TagName } from '../tags/tag-chip';
import { scenarioCopy as copy } from './copy';

/** Chosen tags as chips, with the rest picked from a menu that stays open. */
export function TagSelect({
  id,
  tags,
  value,
  disabled,
  invalid = false,
  describedBy,
  onChange,
}: {
  id: string;
  tags: readonly Tag[];
  value: readonly string[];
  disabled: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const selected = tags.filter((tag) => value.includes(tag.id));
  const needle = query.trim().toLowerCase();
  const shown = tags.filter((tag) => tag.name.toLowerCase().includes(needle));
  const toggle = (tagId: string, checked: boolean) =>
    onChange(
      checked
        ? [...value, tagId]
        : value.filter((selectedId) => selectedId !== tagId),
    );
  return (
    <div
      className={cn(
        'relative min-h-10 w-full rounded-md border border-[var(--color-border-control)] bg-[var(--color-bg-canvas)] focus-within:border-[var(--color-border-accent)]',
        invalid && 'border-[var(--color-bg-danger-solid)]',
      )}
    >
      <div className="pointer-events-none relative z-10 flex min-h-10 flex-wrap items-center gap-1.5 py-1.5 pr-8 pl-2">
        {selected.map((tag) => (
          <span
            key={tag.id}
            className="pointer-events-auto inline-flex items-center gap-0.5"
          >
            <TagName name={tag.name} slug={tag.slug} />
            <button
              type="button"
              className="inline-flex size-5 items-center justify-center rounded text-[var(--color-icon-secondary)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
              disabled={disabled}
              aria-label={copy.removeTag(tag.name)}
              onClick={() => toggle(tag.id, false)}
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <DropdownMenu
        onOpenChange={(open) => {
          if (!open) setQuery('');
        }}
      >
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-describedby={describedBy}
            className="absolute inset-0 flex cursor-pointer items-center px-2 text-left text-sm outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            {selected.length === 0 ? (
              <span className="text-[var(--color-text-placeholder)]">
                {copy.chooseTags}
              </span>
            ) : (
              <span className="sr-only">
                {copy.tagsSelected(selected.length)}
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className="ml-auto size-3.5 shrink-0 text-[var(--color-icon-secondary)]"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-60 overflow-y-auto p-1">
          <div className="p-1" onKeyDown={(event) => event.stopPropagation()}>
            <Input
              type="search"
              aria-label={copy.searchTags}
              placeholder={copy.searchTags}
              value={query}
              disabled={disabled}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
            />
          </div>
          {shown.map((tag) => (
            <DropdownMenuCheckboxItem
              key={tag.id}
              checked={value.includes(tag.id)}
              disabled={disabled}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => toggle(tag.id, checked === true)}
            >
              <TagName name={tag.name} slug={tag.slug} />
            </DropdownMenuCheckboxItem>
          ))}
          {shown.length === 0 ? (
            <p className="px-2.5 py-2 text-sm text-muted-foreground">
              {tags.length === 0 ? copy.noTags : copy.noTagMatches}
            </p>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
