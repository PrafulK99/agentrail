'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  organizationProviderCredentialDeleteResponseSchema,
  organizationProviderCredentialListResponseSchema,
  organizationProviderCredentialSchema,
  organizationProviderCredentialUpsertRequestSchema,
  type OrganizationByokProvider,
  type OrganizationProviderCredentialUpsertRequest,
} from '@agentrail/contracts';
import { useApi } from '../../lib/auth/use-api';
import { useOrganization } from '../../lib/organization-context';

function providerCredentialsKey(orgId: string) {
  return ['organization', orgId, 'provider-credentials'] as const;
}

export function useOrganizationProviderCredentials(enabled: boolean) {
  const api = useApi();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: providerCredentialsKey(organization.id),
    enabled,
    queryFn: ({ signal }) =>
      api(
        `/v1/organizations/${encodeURIComponent(organization.id)}/provider-credentials`,
        organizationProviderCredentialListResponseSchema,
        { signal },
      ),
  });
}

export function usePutOrganizationProviderCredential() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { organization } = useOrganization();
  return useMutation({
    mutationFn: (input: {
      provider: OrganizationByokProvider;
      body: OrganizationProviderCredentialUpsertRequest;
    }) =>
      api(
        `/v1/organizations/${encodeURIComponent(organization.id)}/provider-credentials/${encodeURIComponent(input.provider)}`,
        organizationProviderCredentialSchema,
        {
          method: 'PUT',
          body: organizationProviderCredentialUpsertRequestSchema.parse(
            input.body,
          ),
        },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: providerCredentialsKey(organization.id),
      });
    },
  });
}

export function useDeleteOrganizationProviderCredential() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { organization } = useOrganization();
  return useMutation({
    mutationFn: (provider: OrganizationByokProvider) =>
      api(
        `/v1/organizations/${encodeURIComponent(organization.id)}/provider-credentials/${encodeURIComponent(provider)}`,
        organizationProviderCredentialDeleteResponseSchema,
        { method: 'DELETE' },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: providerCredentialsKey(organization.id),
      });
    },
  });
}
