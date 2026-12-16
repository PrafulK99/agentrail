import { Suspense } from 'react';
import { RepositoriesLoading } from '../../../../features/repositories/repository-states';
import { RepositoriesScreen } from '../../../../features/repositories/screen';

// The screen reads its sort, stack and page from the URL.
export default function RepositoriesPage() {
  return (
    <Suspense fallback={<RepositoriesLoading />}>
      <RepositoriesScreen />
    </Suspense>
  );
}
