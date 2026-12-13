import type { ReactNode } from 'react';
import { ContextProvider } from '../../features/context/provider';
import { AccessCheckingProvider } from '../../features/run-access/access-checking';
import { SetupGate } from '../../features/setup/setup-gate';
import { AppShell } from './app-shell';

// The organization's product: its context, the Setup gate and then the shell.
// The gate sits outside the shell, so an unfinished setup never shows the
// sidebar or any page inside it. The chat is the shell's right-hand column.
// The access read sits inside the gate, so the sign-up ask only ever appears
// after Finish, and nothing in Setup waits on it.
export function ProductFrame({ children }: { children: ReactNode }) {
  return (
    <ContextProvider refreshNotice="page">
      <SetupGate>
        <AccessCheckingProvider>
          <AppShell>{children}</AppShell>
        </AccessCheckingProvider>
      </SetupGate>
    </ContextProvider>
  );
}
