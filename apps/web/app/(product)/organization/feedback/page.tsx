import { Suspense } from 'react';
import { ProjectsLoading } from '../../../../features/feedback/project-states';
import { FeedbackScreen } from '../../../../features/feedback/screen';

// The screen reads its search, filters and page from the URL.
export default function FeedbackPage() {
  return (
    <Suspense fallback={<ProjectsLoading />}>
      <FeedbackScreen />
    </Suspense>
  );
}
