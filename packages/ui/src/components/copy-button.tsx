'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { Button } from './button';

type CopyState = 'idle' | 'copied' | 'failed';

// Copies `value` to the clipboard. For a moment afterwards its label says
// whether that worked. `labeled` draws the words as well as the icon, for a
// row or a prompt; without it the button is only an icon.
export function CopyButton({
  value,
  labels,
  labeled,
  className,
}: {
  value: string;
  labels: Record<CopyState, string>;
  labeled?: {
    text: string;
    variant?: 'secondary' | 'primary' | 'outline' | 'ghost';
    size?: 'sm' | 'compact' | 'default';
    trailing?: 'arrow';
  };
  className?: string | undefined;
}) {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const Icon = { idle: Copy, copied: Check, failed: X }[state];
  const arrow = labeled?.trailing === 'arrow' && state === 'idle';
  function copy() {
    copyText(value).then(
      () => setState('copied'),
      () => setState('failed'),
    );
  }
  if (!labeled) {
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={labels[state]}
        title={labels[state]}
        onClick={copy}
      >
        <Icon aria-hidden="true" />
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size={labeled.size ?? 'compact'}
      variant={labeled.variant ?? 'secondary'}
      className={cn('font-medium', className)}
      aria-label={labels[state]}
      onClick={copy}
    >
      {arrow ? null : (labeled.size ?? 'compact') === 'compact' ? (
        <Icon aria-hidden="true" className="size-3" />
      ) : (
        <Icon aria-hidden="true" />
      )}
      {state === 'copied'
        ? 'Copied'
        : state === 'failed'
          ? 'Couldn’t copy'
          : labeled.text}
      {arrow ? <ArrowRight aria-hidden="true" /> : null}
    </Button>
  );
}

// A page served without a secure context has no clipboard to write to; that
// fails here like any refused write.
async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}
