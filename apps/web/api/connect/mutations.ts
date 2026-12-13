'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@agentrail/web-auth';
import type { ConnectApproveRequest } from '@agentrail/contracts';
import { useApi } from '../../lib/auth/use-api';
import { connectKeys } from './keys';
import { approveConnectRequest, denyConnectRequest } from './requests';

/**
 * The answer is where the browser goes next; nothing here is cached. A
 * refused answer reads the request again, which shows whether it ended.
 */
function useConnectAnswer<TInput>(
  uid: string,
  answer: (input: TInput) => Promise<{ finishUrl: string }>,
) {
  const { user } = useSession();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: answer,
    onError: () =>
      cache.invalidateQueries({ queryKey: connectKeys.request(user?.id, uid) }),
  });
}

export function useApproveConnectRequest(uid: string) {
  const api = useApi();
  return useConnectAnswer(uid, (body: ConnectApproveRequest) =>
    approveConnectRequest(api, uid, body),
  );
}

export function useDenyConnectRequest(uid: string) {
  const api = useApi();
  return useConnectAnswer(uid, () => denyConnectRequest(api, uid));
}
