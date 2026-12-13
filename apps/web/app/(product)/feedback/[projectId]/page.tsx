import { Suspense } from 'react';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { feedbackCopy } from '../../../../features/feedback/copy';
import { FeedbackProjectScreen } from '../../../../features/feedback/project-screen';

export default async function FeedbackProjectPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading label={feedbackCopy.loadingPage} presentation="summary" />
      }
    >
      <FeedbackProjectScreen projectId={projectId} />
    </Suspense>
  );
}
