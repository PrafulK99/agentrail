'use client';
import { Button } from '@agentrail/ui/components/button';
import { ArrowRight } from 'lucide-react';
import { vaultCopy as copy } from './copy';
import type { PlacedEntity } from './model';

export type Inspect = (block: PlacedEntity, trigger: HTMLButtonElement) => void;

/** Opens a thing's every fact in the inspector. */
export function InspectButton({
  block,
  label,
  onInspect,
}: {
  block: PlacedEntity;
  label: string;
  onInspect: Inspect;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={copy.inspectFor(label)}
      onClick={(event) => onInspect(block, event.currentTarget)}
    >
      {copy.inspect}
      <ArrowRight data-icon="inline-end" />
    </Button>
  );
}
