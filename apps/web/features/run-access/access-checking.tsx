'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { toast } from '@agentrail/ui/components/sonner';
import { useAccess } from '../../api/run-access/queries';
import { useOrganization } from '../../lib/organization-context';
import { signUpAskCopy } from './copy';

/** How often the read is asked again while a login or invitation is checked. */
const CHECKING_POLL_MS = 5_000;

type AccessChecking = {
  access: ReturnType<typeof useAccess>;
  checking: boolean;
  startChecking: () => void;
  /** Stops showing the check; getting in itself goes on. */
  stopChecking: () => void;
};

const AccessCheckingContext = createContext<AccessChecking | null>(null);

/**
 * The access read for the product shell, read once for Admins (a member never
 * asks), and what the sign-up ask and the Access page share after an Admin
 * acted on either: checking, and one toast when our agent is in.
 */
export function AccessCheckingProvider({ children }: { children: ReactNode }) {
  const { role, workspace } = useOrganization();
  const [checking, setChecking] = useState(false);
  const access = useAccess({
    enabled: role === 'admin',
    pollMs: checking ? CHECKING_POLL_MS : false,
    // An attempt can end while the tab is hidden; polling on there catches
    // still trying, so a refusal identical to the old one still ends the
    // check.
    pollInBackground: checking,
  });
  const read = access.data;
  const product = workspace.name;

  // After an Admin acted, the read keeps answering the refusal already shown
  // until getting in's new attempt exists. TanStack Query hands back the same
  // object for an unchanged answer (structural sharing), so only a changed
  // read is news: still trying keeps checking, anything else ends it.
  // Adjusted while rendering, when a new read arrives (React's "storing
  // information from previous renders").
  const [seen, setSeen] = useState(read);
  // A new object per sign-in, so the toast shows once for each.
  const [signedIn, setSignedIn] = useState<{ text: string } | null>(null);
  if (read !== seen) {
    setSeen(read);
    if (checking && read !== undefined && read.state !== 'still_trying') {
      setChecking(false);
      if (read.state === 'signed_in')
        setSignedIn({ text: signUpAskCopy.signedIn(product) });
    }
  }
  useEffect(() => {
    if (signedIn) toast.success(signedIn.text);
  }, [signedIn]);

  return (
    <AccessCheckingContext
      value={{
        access,
        checking,
        startChecking: () => setChecking(true),
        stopChecking: () => setChecking(false),
      }}
    >
      {children}
    </AccessCheckingContext>
  );
}

export function useAccessChecking() {
  const context = useContext(AccessCheckingContext);
  if (!context) throw new Error('AccessCheckingProvider is required');
  return context;
}
