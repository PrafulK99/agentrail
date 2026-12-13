'use client';

import { PageSample } from '../tour/page-sample';
import { useFeedbackProjectPage } from '../../api/feedback/queries';
import { useOrganization } from '../../lib/organization-context';
import { ProjectsPanel } from './projects-panel';

export function FeedbackScreen() {
  const real = useFeedbackProjectPage({ page: 1, pageSize: 1 });
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.total === 0}
    >
      <FeedbackScreenContent />
    </PageSample>
  );
}

function FeedbackScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto w-full max-w-[1280px] min-w-0"
    >
      <ProjectsPanel />
    </div>
  );
}
