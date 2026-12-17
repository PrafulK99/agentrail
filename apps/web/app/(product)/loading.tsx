import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { contextCopy } from '../../features/context/copy';

export default function ProductRouteLoading() {
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col">
      <LoadingSkeleton label={contextCopy.loadingPage} presentation="table" />
    </div>
  );
}
