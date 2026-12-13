'use client';

import { PageSample } from '../tour/page-sample';
import { useExecutionPage } from '../../api/simulations/queries';
import { useOrganization } from '../../lib/organization-context';
import { ExecutionsPanel } from './executions-panel';

// Filters, search, and the page live in the URL, so a view can be shared.
export function ExecutionsScreen() {
  const real = useExecutionPage({
    filters: {},
    search: '',
    page: 1,
    pageSize: 1,
  });
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.total === 0}
    >
      <ExecutionsScreenContent />
    </PageSample>
  );
}

function ExecutionsScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0"
    >
      <ExecutionsPanel />
    </div>
  );
}
