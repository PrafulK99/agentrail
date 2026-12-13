import { useState } from 'react';

/**
 * One action a view runs through its host: whether it is under way and
 * whether it failed, so a button can say so instead of doing nothing.
 */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = (action: () => Promise<void>) => {
    setPending(true);
    setFailed(false);
    action().then(
      () => setPending(false),
      () => {
        setPending(false);
        setFailed(true);
      },
    );
  };
  return { pending, failed, run };
}
