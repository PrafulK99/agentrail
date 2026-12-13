import type { ReactNode } from 'react';
import { RequestError } from './request-error';
import { commandCopy } from '../../copy/command';
export function CommandFeedback({
  error,
  pending,
  uncertain,
  pendingMessage = commandCopy.pending,
  uncertainMessage = commandCopy.unknown,
  errorMessage,
  children,
}: {
  error: unknown;
  pending: boolean;
  uncertain: boolean;
  pendingMessage?: string;
  uncertainMessage?: string;
  errorMessage?: string;
  children?: ReactNode;
}) {
  return (
    <>
      {error ? (
        <RequestError
          error={error}
          {...(errorMessage !== undefined ? { message: errorMessage } : {})}
        />
      ) : null}
      {pending || uncertain ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          {pending ? pendingMessage : uncertainMessage}
        </p>
      ) : null}
      {children}
    </>
  );
}

export function CommandActionLabel({
  pending,
  command,
  children,
}: {
  pending: boolean;
  command: { awaitingRefresh: boolean; operation: unknown; uncertain: boolean };
  children: ReactNode;
}) {
  if (pending) return commandCopy.processing;
  if (command.awaitingRefresh) return commandCopy.retryRefresh;
  if (command.operation || command.uncertain) return commandCopy.check;
  return children;
}
