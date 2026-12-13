import type { JourneyStepContext } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';

export function PlacementBadge({
  placement,
  diagnostic,
}: {
  diagnostic?: boolean | undefined;
  placement: JourneyStepContext['placement'];
}) {
  return (
    <Badge
      variant={
        diagnostic
          ? 'outline'
          : placement === 'proven'
            ? 'success'
            : placement === 'ambiguous'
              ? 'warning'
              : 'outline'
      }
    >
      {diagnostic ? journeysCopy.diagnostic : copy.placement(placement)}
    </Badge>
  );
}
