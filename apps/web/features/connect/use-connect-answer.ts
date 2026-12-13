'use client';
import { useState } from 'react';
import {
  useApproveConnectRequest,
  useDenyConnectRequest,
} from '../../api/connect/mutations';

/**
 * Approving or declining an app hands the browser back to the sign-in
 * server, which finishes the app's sign-in: the answer is the address to go
 * to. The page stays busy until the browser leaves.
 */
export function useConnectAnswer(uid: string) {
  const approval = useApproveConnectRequest(uid);
  const denial = useDenyConnectRequest(uid);
  const [leaving, setLeaving] = useState(false);
  function leave({ finishUrl }: { finishUrl: string }) {
    setLeaving(true);
    window.location.assign(finishUrl);
  }
  return {
    approve: (organizationId: string) => {
      denial.reset();
      approval.mutate({ organizationId }, { onSuccess: leave });
    },
    deny: () => {
      approval.reset();
      denial.mutate(undefined, { onSuccess: leave });
    },
    approving: approval.isPending || (leaving && approval.isSuccess),
    denying: denial.isPending || (leaving && denial.isSuccess),
    busy: approval.isPending || denial.isPending || leaving,
    error: approval.error ?? denial.error,
  };
}
