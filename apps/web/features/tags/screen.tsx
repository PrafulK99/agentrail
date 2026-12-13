'use client';

import { PageSample } from '../tour/page-sample';
import { useAllTags } from '../../api/tags/queries';
import { useOrganization } from '../../lib/organization-context';
import { TagsPanel } from './tags-panel';

export function TagsScreen() {
  const real = useAllTags();
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.length === 0}
    >
      <TagsScreenContent />
    </PageSample>
  );
}

function TagsScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0 pt-6"
    >
      <TagsPanel />
    </div>
  );
}
