'use client';

import { useEffect, useState } from 'react';

// How long a read may take before the page says it is still loading.
const SLOW_READ_MS = 1_000;

/**
 * The loading sentence, shown once a read has taken longer than a second.
 * The skeleton's own status already announces it to a screen reader, so this
 * line is for sight only.
 */
export function SlowLoading({ label }: { label: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_READ_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <p aria-hidden="true" className="text-xs text-muted-foreground">
      {label}
    </p>
  );
}
