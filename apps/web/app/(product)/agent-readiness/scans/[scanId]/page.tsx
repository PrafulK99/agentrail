import { Suspense } from 'react';
import { PageLoading } from '../../../../../components/feedback/page-loading';
import { scanCopy } from '../../../../../features/agent-readiness/copy';
import { ScanScreen } from '../../../../../features/agent-readiness/scan-screen';

export default async function AgentReadinessScanPage({
  params,
}: {
  params: Promise<{ scanId: string }>;
}) {
  const { scanId } = await params;
  return (
    <Suspense
      fallback={<PageLoading label={scanCopy.loading} presentation="summary" />}
    >
      <ScanScreen scanId={scanId} />
    </Suspense>
  );
}
