'use client';

import type { ComponentProps, ReactNode } from 'react';

import { Checkbox } from './checkbox';
import { Label } from './label';

// One choice in a set of checkboxes, as a small bordered card: the box, then
// what it chooses. The caller decides which are ticked and which can be.
export function CheckboxOption({
  children,
  ...checkbox
}: ComponentProps<typeof Checkbox> & { children: ReactNode }) {
  return (
    <Label className="min-w-0 items-start gap-2 border border-border px-2.5 py-2 text-[13px] font-medium">
      <Checkbox className="mt-0.5" {...checkbox} />
      {children}
    </Label>
  );
}
