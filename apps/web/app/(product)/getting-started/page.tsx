import { Suspense } from 'react';
import {
  GetStartedLoading,
  GetStartedScreen,
} from '../../../features/get-started/screen';

// The screen reads the selected step from the URL.
export default function GetStartedPage() {
  return (
    <Suspense fallback={<GetStartedLoading />}>
      <GetStartedScreen />
    </Suspense>
  );
}
