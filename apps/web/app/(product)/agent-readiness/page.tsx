import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { readinessCopy } from '../../../features/agent-readiness/copy';
import { AgentReadinessScreen } from '../../../features/agent-readiness/screen';

export default function AgentReadinessPage() {
  return (
    <Suspense
      fallback={
        <PageLoading label={readinessCopy.loading} presentation="table" />
      }
    >
      <AgentReadinessScreen />
    </Suspense>
  );
}
