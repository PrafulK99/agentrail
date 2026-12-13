'use client';

import { useContext } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Button } from '@agentrail/ui/components/button';
import { ButtonTooltip } from '@agentrail/ui/components/button-tooltip';
import { useSdkSetupAvailability } from '../../api/sdk-setup/queries';
import { routes } from '../../lib/routes';
import { TourRequestContext } from '../../lib/tour-request-context';
import { sdkCopy } from './copy';

// Opens SDK setup once the API says it is available to the organization.
// Until it answers, and when the check fails, the button stays disabled: a
// failed check says it failed, never that setup is coming.
export function AskCoonForPullRequest({
  variant = 'secondary',
}: {
  variant?: 'primary' | 'secondary';
}) {
  // The tour shows sample pages, where setup cannot be opened.
  const inTour = useContext(TourRequestContext);
  const availability = useSdkSetupAvailability(!inTour);
  if (!inTour && availability.data?.available === true)
    return (
      <Button asChild size="sm" variant={variant}>
        <Link href={routes.journeysSetup}>
          <CoonMark className="h-4 w-[34px]" />
          {sdkCopy.askCoon}
        </Link>
      </Button>
    );
  const tooltip = inTour
    ? sdkCopy.inTour
    : availability.data?.available === false
      ? sdkCopy.comingSoon
      : availability.isError
        ? sdkCopy.availabilityFailed
        : sdkCopy.checkingAvailability;
  return (
    <ButtonTooltip
      type="button"
      size="sm"
      variant={variant}
      disabled
      aria-label={sdkCopy.askCoon}
      tooltip={tooltip}
    >
      <CoonMark className="h-4 w-[34px]" />
      {sdkCopy.askCoon}
    </ButtonTooltip>
  );
}

// Coon peeking over the edge, as on the chat panel.
function CoonMark({ className }: { className: string }) {
  return (
    <Image
      src="/brand/agentrail-mascot-peek.svg"
      alt=""
      aria-hidden="true"
      width={100}
      height={46}
      className={className}
      unoptimized
    />
  );
}
