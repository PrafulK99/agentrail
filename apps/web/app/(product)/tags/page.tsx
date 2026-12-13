import { Suspense } from 'react';
import { SetupLayout } from '../../../components/layout/setup-layout';
import { TagsLoading } from '../../../features/tags/tag-states';
import { TagsScreen } from '../../../features/tags/screen';

// The screen reads its group, sort, and page from the URL.
export default function TagsPage() {
  return (
    <SetupLayout>
      <Suspense fallback={<TagsLoading />}>
        <TagsScreen />
      </Suspense>
    </SetupLayout>
  );
}
