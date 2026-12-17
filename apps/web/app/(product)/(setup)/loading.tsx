import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { contextCopy } from '../../../features/context/copy';

export default function SetupRouteLoading() {
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col pt-6">
      <LoadingSkeleton label={contextCopy.loadingPage} presentation="table" />
    </div>
  );
}
