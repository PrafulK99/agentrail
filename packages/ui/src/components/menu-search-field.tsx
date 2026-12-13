'use client';

import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';

import { cn } from '../lib/utils';
import { Kbd } from './kbd';

function MenuSearchField({
  placeholder = 'Search',
  onValueChange,
  className,
}: {
  placeholder?: string;
  onValueChange: (value: string) => void;
  className?: string | undefined;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (
        event.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }

    window.addEventListener('keydown', handleShortcut);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      clearTimeout(timerRef.current);
    };
  }, []);

  function updateValue(nextValue: string) {
    setValue(nextValue);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => onValueChange(nextValue), 150);
  }

  return (
    <label
      data-slot="menu-search-field"
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded border border-[var(--color-border-control)] bg-card px-2.5 focus-within:border-[var(--color-border-accent)]',
        className,
      )}
    >
      <Search
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="search"
        aria-label={placeholder}
        value={value}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground"
        onChange={(event) => updateValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value.length > 0) {
            event.preventDefault();
            updateValue('');
          }
        }}
      />
      <Kbd aria-hidden="true">/</Kbd>
    </label>
  );
}

export { MenuSearchField };
