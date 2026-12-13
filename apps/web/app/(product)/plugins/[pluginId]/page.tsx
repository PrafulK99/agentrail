import { Suspense } from 'react';
import { PluginScreen } from '../../../../features/plugin-performance/plugins-screen';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { performanceCopy } from '../../../../features/plugin-performance/copy';
export default async function PluginPage({
  params,
}: {
  params: Promise<{ pluginId: string }>;
}) {
  const { pluginId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading label={performanceCopy.loading} presentation="summary" />
      }
    >
      <PluginScreen id={pluginId} />
    </Suspense>
  );
}
