import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { integrationProviderSchema } from '@agentrail/contracts';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { IntegrationCallbackScreen } from '../../../../features/integrations/callback-screen';
import { integrationsCopy } from '../../../../features/integrations/copy';

export default async function IntegrationCallbackPage({
  params,
}: {
  params: Promise<{ provider: string }>;
}) {
  const parsed = integrationProviderSchema.safeParse((await params).provider);
  if (!parsed.success) notFound();
  const provider = parsed.data;
  return (
    <Suspense
      fallback={
        <PageLoading
          label={integrationsCopy.finishing(integrationsCopy.vendors[provider])}
          presentation="summary"
        />
      }
    >
      <IntegrationCallbackScreen provider={provider} />
    </Suspense>
  );
}
