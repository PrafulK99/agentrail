import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { executionCopy } from '../../../features/executions/copy';
import { ExecutionsScreen } from '../../../features/executions/screen';

export default function ExecutionsPage() {
  return (
    <Suspense
      fallback={
        <PageLoading label={executionCopy.loading} presentation="table" />
      }
    >
      <ExecutionsScreen />
    </Suspense>
  );
}
