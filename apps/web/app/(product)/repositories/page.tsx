import { Suspense } from 'react';
import { SetupLayout } from '../../../components/layout/setup-layout';
import { RepositoriesLoading } from '../../../features/repositories/repository-states';
import { RepositoriesScreen } from '../../../features/repositories/screen';

// The screen reads its sort, stack and page from the URL.
export default function RepositoriesPage() {
  return (
    <SetupLayout>
      <Suspense fallback={<RepositoriesLoading />}>
        <RepositoriesScreen />
      </Suspense>
    </SetupLayout>
  );
}
