'use client';

import { useEffect, useRef, useState } from 'react';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { useCreateJourneySourceMutation } from '../../api/journeys/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { isUnconfirmedCreate } from '../../lib/api-error-message';
import { journeysCopy as copy } from './copy';
import { CreatedSourceDialog } from './created-source';
import { SourceDialog, type InstalledKind } from './source-dialog';

// Names a source, then shows its key or secret once. A create whose answer
// was lost keeps the buttons off until the person says nothing new is listed.
export function useSourceFlow({
  onBack,
  onRecover,
}: {
  onBack?: () => void;
  onRecover: () => void;
}) {
  const create = useCreateJourneySourceMutation();
  const [kind, setKind] = useState<InstalledKind>();
  const keptKind = useKept(kind);
  const keptCreated = useKept(create.data);
  // Whether the dialog was reached through the chooser, which Back returns
  // to. A control that names the kind itself offers Cancel instead.
  const [chosen, setChosen] = useState(true);
  const unconfirmed = isUnconfirmedCreate(true, create.error);
  const restore = useRef(onRecover);
  const unlocking = useRef(false);
  const recover = useRef(onRecover);

  useEffect(() => {
    recover.current = onRecover;
  }, [onRecover]);

  useEffect(() => {
    if (unconfirmed || !unlocking.current) return;
    unlocking.current = false;
    recover.current();
  }, [unconfirmed]);

  function start(
    next: InstalledKind,
    focus: () => void,
    from: 'chooser' | 'direct' = 'chooser',
  ) {
    restore.current = focus;
    setChosen(from === 'chooser');
    setKind(next);
  }

  function close() {
    setKind(undefined);
    if (!unconfirmed) create.reset();
  }

  const notice =
    unconfirmed && kind === undefined ? (
      <RequestError
        error={create.error}
        // eslint-disable-next-line no-restricted-syntax -- shown only for a write whose outcome is unknown, which got no API answer to show
        message={copy.sourceUnconfirmed}
        retry={() => {
          unlocking.current = true;
          create.reset();
        }}
        retryLabel={copy.sourceNoneListed}
      />
    ) : null;

  const dialogs = (
    <>
      <HoldOpen open={kind !== undefined && !create.data}>
        {keptKind !== undefined ? (
          <SourceDialog
            open={kind !== undefined && !create.data}
            kind={keptKind}
            create={create}
            onClose={close}
            {...(onBack && chosen
              ? {
                  onBack: () => {
                    close();
                    onBack();
                  },
                }
              : {})}
            restoreFocus={() => restore.current()}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={create.data !== undefined}>
        {keptCreated ? (
          <CreatedSourceDialog
            open={create.data !== undefined}
            source={keptCreated}
            onClose={() => {
              setKind(undefined);
              create.reset();
            }}
            restoreFocus={() => restore.current()}
          />
        ) : null}
      </HoldOpen>
    </>
  );

  return { start, unconfirmed, notice, dialogs };
}
