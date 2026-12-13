'use client';

import { useState } from 'react';
import {
  BellOff,
  BellRing,
  Copy,
  Link2,
  PanelRight,
  RotateCw,
} from 'lucide-react';
import type { RecommendationStatus } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { DropdownMenuItem } from '@agentrail/ui/components/dropdown-menu';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useMuteRecommendationMutation,
  useRecheckRecommendationMutation,
  useRecommendationPrompt,
  useUnmuteRecommendationMutation,
} from '../../api/recommendations/mutations';
import { errorMessage, writeErrorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { recommendationsCopy as copy } from './copy';

function clipboardFailure(error: unknown) {
  return error instanceof DOMException && error.name === 'NotAllowedError'
    ? copy.copyFailed
    : errorMessage(error);
}

/** Copies the API's prompt word for word; a refused clipboard says so. */
function useCopyPrompt() {
  const prompt = useRecommendationPrompt();
  const [copying, setCopying] = useState(false);
  function copyPrompt(id: string) {
    setCopying(true);
    prompt(id)
      .then((text) => navigator.clipboard.writeText(text))
      .then(
        () => {
          setCopying(false);
          toast.success(copy.copied);
        },
        (error: unknown) => {
          setCopying(false);
          toast.error(clipboardFailure(error));
        },
      );
  }
  return { copyPrompt, copying };
}

/** The detail's own address, so the link opens this recommendation. */
function copyLink(id: string) {
  navigator.clipboard
    .writeText(`${window.location.origin}${routes.recommendation(id)}`)
    .then(
      () => toast.success(copy.linkCopied),
      (error: unknown) => toast.error(clipboardFailure(error)),
    );
}

/**
 * One click mutes or unmutes: no dialog and no reason. Each write owns its
 * toast; the mutation reads the list, detail and sidebar count again. The
 * promise form keeps the toast when the menu or the row has gone by the time
 * the write answers (a muted row leaves the Open list).
 */
function useStatusActions() {
  const muteWrite = useMuteRecommendationMutation();
  const unmuteWrite = useUnmuteRecommendationMutation();
  const recheckWrite = useRecheckRecommendationMutation();
  const onError = (error: unknown) => {
    toast.error(writeErrorMessage(error));
  };
  return {
    mute: (id: string) => {
      muteWrite.mutateAsync(id).then(() => toast.success(copy.muted), onError);
    },
    unmute: (id: string) => {
      unmuteWrite
        .mutateAsync(id)
        .then(() => toast.success(copy.unmuted), onError);
    },
    recheck: (id: string) => {
      recheckWrite
        .mutateAsync(id)
        .then(
          (started) => toast.success(copy.recheckStarted(started.runs)),
          onError,
        );
    },
    pending:
      muteWrite.isPending || unmuteWrite.isPending || recheckWrite.isPending,
  };
}

/**
 * The ⋯ menu's items for one recommendation. Open details and Copy prompt
 * show on a row only; Recheck only when the API offers it.
 */
export function RecommendationMenuItems({
  id,
  status,
  recheckOffered,
  onOpen,
}: {
  id: string;
  status: RecommendationStatus;
  recheckOffered: boolean;
  /** On a row: opens its detail. Absent on the detail itself. */
  onOpen?: (() => void) | undefined;
}) {
  const { copyPrompt } = useCopyPrompt();
  const actions = useStatusActions();
  return (
    <>
      {onOpen ? (
        <DropdownMenuItem onSelect={onOpen}>
          <PanelRight aria-hidden="true" />
          {copy.openDetails}
        </DropdownMenuItem>
      ) : null}
      {onOpen ? (
        <DropdownMenuItem onSelect={() => copyPrompt(id)}>
          <Copy aria-hidden="true" />
          {copy.copyPromptItem}
        </DropdownMenuItem>
      ) : null}
      {recheckOffered ? (
        <DropdownMenuItem
          disabled={actions.pending}
          onSelect={() => actions.recheck(id)}
        >
          <RotateCw aria-hidden="true" />
          {copy.recheck}
        </DropdownMenuItem>
      ) : null}
      {status === 'muted' ? (
        <DropdownMenuItem
          disabled={actions.pending}
          onSelect={() => actions.unmute(id)}
        >
          <BellRing aria-hidden="true" />
          {copy.unmute}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          disabled={actions.pending}
          onSelect={() => actions.mute(id)}
        >
          <BellOff aria-hidden="true" />
          {copy.mute}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => copyLink(id)}>
        <Link2 aria-hidden="true" />
        {copy.copyLink}
      </DropdownMenuItem>
    </>
  );
}

/** The Fix prompt's copy button. */
export function CopyPromptButton({ id }: { id: string }) {
  const { copyPrompt, copying } = useCopyPrompt();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={copying}
      onClick={() => copyPrompt(id)}
    >
      <Copy aria-hidden="true" data-icon="inline-start" />
      {copying ? copy.copying : copy.copyPrompt}
    </Button>
  );
}

/** The detail's primary action, shown only when the API offers a Recheck. */
export function RecheckButton({ id }: { id: string }) {
  const actions = useStatusActions();
  return (
    <Button
      type="button"
      size="sm"
      disabled={actions.pending}
      onClick={() => actions.recheck(id)}
    >
      <RotateCw aria-hidden="true" data-icon="inline-start" />
      {copy.recheck}
    </Button>
  );
}
