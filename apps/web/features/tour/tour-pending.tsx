import type { ReactNode } from 'react';

// The tour waits while this is mounted. `contents` keeps the loading
// block in its parent's layout.
export function TourPending({ children }: { children: ReactNode }) {
  return (
    <div data-tour-pending className="contents">
      {children}
    </div>
  );
}
