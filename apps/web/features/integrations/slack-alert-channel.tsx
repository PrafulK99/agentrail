'use client';

import { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  slackAlertChannelRequestSchema,
  type SlackAlertChannelRequest,
  type SlackChannelList,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useClearSlackAlertChannel,
  useSetSlackAlertChannel,
} from '../../api/journey-alerts/mutations';
import { useSlackAlertChannels } from '../../api/journey-alerts/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { integrationsCopy } from './copy';

const copy = integrationsCopy.alertChannel;

/**
 * The Slack channel journey alerts go to. Shown to Admins under a
 * connected Slack; clearing it stops Slack messages.
 */
export function SlackAlertChannel() {
  const labelId = useId();
  const channels = useSlackAlertChannels();
  return (
    <section
      aria-labelledby={labelId}
      className="flex w-full flex-col gap-2 rounded-md border border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] p-[15px]"
    >
      <h3 id={labelId} className="text-sm leading-5 font-medium">
        {copy.title}
      </h3>
      <p className="text-xs leading-[17px] text-muted-foreground">
        {copy.hint}
      </p>
      {hasBlockingQueryError(channels) ? (
        <RequestError
          error={channels.error}
          message={readFailure(channels.error, copy.loadFailed)}
          retry={() => void channels.refetch()}
        />
      ) : channels.data === undefined ? (
        <span role="status">
          <span className="sr-only">{copy.loading}</span>
          <Skeleton aria-hidden="true" className="h-8 w-56" />
        </span>
      ) : (
        <>
          {channels.isError ? (
            <RequestError
              error={channels.error}
              message={readFailure(channels.error, copy.refreshFailed)}
              presentation="refresh"
              retry={() => void channels.refetch()}
            />
          ) : null}
          <ChannelPicker list={channels.data} labelId={labelId} />
        </>
      )}
    </section>
  );
}

function ChannelPicker({
  list,
  labelId,
}: {
  list: SlackChannelList;
  labelId: string;
}) {
  const save = useSetSlackAlertChannel();
  const clear = useClearSlackAlertChannel();
  const selected = list.selected;
  // The saved channel until the Admin picks another; a refresh updates it
  // only while the pick is untouched.
  const form = useForm<SlackAlertChannelRequest>({
    resolver: zodResolver(slackAlertChannelRequestSchema),
    values: { channelId: selected?.id ?? '' },
    resetOptions: { keepDirtyValues: true },
  });
  const pending = save.isPending || clear.isPending;
  const error = save.error ?? clear.error;
  return (
    <>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          void form.handleSubmit(({ channelId }) => {
            clear.reset();
            save.mutate(channelId, {
              onSuccess: ({ channel }) => {
                form.reset({ channelId });
                if (channel) toast.success(copy.saved(channel.name));
              },
            });
          })(event);
        }}
      >
        <Controller
          control={form.control}
          name="channelId"
          render={({ field }) => (
            <Select
              value={field.value}
              onValueChange={field.onChange}
              disabled={pending}
            >
              <SelectTrigger
                aria-labelledby={labelId}
                size="sm"
                className="w-56"
              >
                <SelectValue placeholder={copy.none} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {list.channels.map((channel) => (
                    <SelectItem key={channel.id} value={channel.id}>
                      {copy.channel(channel.name)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        />
        <Button
          type="submit"
          size="sm"
          disabled={pending || !form.formState.isDirty}
        >
          {save.isPending ? copy.saving : copy.save}
        </Button>
        {selected === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => {
              save.reset();
              clear.mutate(undefined, {
                onSuccess: () => {
                  form.reset({ channelId: '' });
                  toast.success(copy.cleared);
                },
              });
            }}
          >
            {clear.isPending ? copy.clearing : copy.clear}
          </Button>
        )}
      </form>
      {error ? (
        <RequestError error={error} message={writeErrorMessage(error)} />
      ) : null}
    </>
  );
}
