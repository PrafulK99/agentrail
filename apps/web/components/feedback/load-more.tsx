import { Button } from '@agentrail/ui/components/button';

export function LoadMore({
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  label,
  loadingLabel,
}: {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
  label: string;
  loadingLabel: string;
}) {
  if (!hasNextPage) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="self-start"
      disabled={isFetchingNextPage}
      onClick={() => void fetchNextPage()}
    >
      {isFetchingNextPage ? loadingLabel : label}
    </Button>
  );
}
