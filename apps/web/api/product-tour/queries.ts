import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { productTourContextKey, tourProgressKey } from './keys';
import { getProductTourContext, getTourProgress } from './requests';

export function useProductTourContext() {
  const api = useApi();
  return useQuery({
    queryKey: productTourContextKey,
    queryFn: ({ signal }) => getProductTourContext(api, signal),
    staleTime: Infinity,
  });
}

export function useTourProgress(userId: string | undefined, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: tourProgressKey(userId),
    queryFn: ({ signal }) => getTourProgress(api, signal),
    enabled: Boolean(userId) && enabled,
    staleTime: Infinity,
  });
}
