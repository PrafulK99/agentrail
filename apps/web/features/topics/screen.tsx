'use client';

import { PageSample } from '../tour/page-sample';
import { useTopicPage } from '../../api/topics/queries';
import { useOrganization } from '../../lib/organization-context';
import { StageNotice } from '../setup/stage-notice';
import { TopicsPanel } from './topics-panel';

export function TopicsScreen() {
  const real = useTopicPage(1, 1);
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.total === 0}
    >
      <TopicsScreenContent />
    </PageSample>
  );
}

function TopicsScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4 pt-6"
    >
      <StageNotice page="generation" />
      <TopicsPanel />
    </div>
  );
}
