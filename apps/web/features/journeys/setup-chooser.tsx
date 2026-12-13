'use client';

import Link from 'next/link';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { routes } from '../../lib/routes';
import { journeysCopy as copy } from './copy';
import type { InstalledKind } from './source-dialog';
import { SetupSteps } from './setup-steps';

// The first-time choice, opened on the journeys page. Later changes live
// in Settings.
export function SetupChooser({
  open,
  onOpenChange,
  onChoose,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (kind: InstalledKind) => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        presentation="focused"
        aria-describedby={undefined}
        className="sm:max-w-[880px]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.setupChooserTitle}</DialogTitle>
        </DialogHeader>
        <SetupSteps current={1} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Option
            title={copy.edgeOption}
            badge={copy.startHere}
            body={copy.edgeOptionBody}
            time={copy.edgeOptionTime}
            onClick={() => onChoose('edge')}
          />
          <Option
            title={copy.browserOption}
            body={copy.browserOptionBody}
            time={copy.browserOptionTime}
            onClick={() => onChoose('browser')}
          />
          <Option
            title={copy.serverOption}
            body={copy.serverOptionBody}
            time={copy.serverOptionTime}
            onClick={() => onChoose('node')}
          />
        </div>
        <DialogFooter className="sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {copy.setupElsewhere}{' '}
            <Link
              href={routes.sources}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              {copy.setupElsewhereLink}
            </Link>
            .
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            {copy.setupLater}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Option({
  title,
  badge,
  body,
  time,
  onClick,
}: {
  title: string;
  badge?: string;
  body: string;
  time: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-start gap-2 rounded-md border border-[var(--color-border-button)] p-4 text-left hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[15px] leading-[22px] font-semibold">
          {title}
        </span>
        {badge ? <Badge variant="success">{badge}</Badge> : null}
      </span>
      <span className="text-[13px] leading-5 text-[var(--color-text-secondary)]">
        {body}
      </span>
      <span className="text-xs text-muted-foreground">{time}</span>
    </button>
  );
}
