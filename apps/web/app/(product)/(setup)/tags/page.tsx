import { Suspense } from 'react';
import { TagsLoading } from '../../../../features/tags/tag-states';
import { TagsScreen } from '../../../../features/tags/screen';

// The screen reads its group, sort, and page from the URL.
export default function TagsPage() {
  return (
    <Suspense fallback={<TagsLoading />}>
      <TagsScreen />
    </Suspense>
  );
}
