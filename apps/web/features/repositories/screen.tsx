'use client';

import { PageSample } from '../tour/page-sample';
import { useStarterRepositories } from '../../api/simulations/queries';
import { useOrganization } from '../../lib/organization-context';
import { RepositoriesPanel } from './repositories-panel';

export function RepositoriesScreen() {
  const real = useStarterRepositories();
  return (
    <PageSample pending={real.isPending} empty={real.data?.length === 0}>
      <RepositoriesScreenContent />
    </PageSample>
  );
}

function RepositoriesScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0 pt-6"
    >
      <RepositoriesPanel />
    </div>
  );
}
