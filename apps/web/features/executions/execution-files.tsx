'use client';

import { useState, type ReactNode } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import type { SimulationDiffResponse } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@agentrail/ui/components/collapsible';
import {
  PatchLineCounts,
  PatchView,
} from '@agentrail/ui/components/patch-view';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import type { useRunDiff } from '../../api/simulations/queries';
import { useRunDiffFile, useRunResults } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { executionDetailCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';

type ChangedFile = SimulationDiffResponse['files'][number];

// What the agent changed, grouped by folder, one file's patch at a time.
export function ExecutionFiles({
  runId,
  attempt,
  diff,
  download,
}: {
  runId: string;
  attempt: number | undefined;
  diff: ReturnType<typeof useRunDiff>;
  download: ReactNode;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const results = useRunResults(runId, attempt);
  const retry = () => void diff.refetch();
  if (diff.isPending)
    return (
      <div role="status">
        <span className="sr-only">{copy.loadingFiles}</span>
        <Skeleton aria-hidden="true" className="h-40 w-full" />
      </div>
    );
  if (hasBlockingQueryError(diff) || !diff.data)
    return (
      <RequestError
        error={diff.error}
        message={readFailure(diff.error, copy.filesUnavailable)}
        presentation="blocking"
        retry={retry}
      />
    );
  const refreshError = diff.isError ? (
    <RequestError
      error={diff.error}
      message={readFailure(diff.error, copy.filesRefreshFailed)}
      presentation="refresh"
      retry={retry}
    />
  ) : null;
  const { files, unavailable } = diff.data;
  const preference = results.data?.sections.some(
    (section) =>
      section.kind === 'final_choice' &&
      section.state === 'judged' &&
      section.items.length > 0,
  );
  if (unavailable !== undefined || files.length === 0)
    return (
      <div className="flex flex-col gap-3">
        {refreshError}
        {unavailable !== undefined ? (
          <p className="text-[13px] text-muted-foreground">{unavailable}</p>
        ) : (
          <div className="rounded-md border border-dashed px-6 py-16 text-center">
            <p className="text-sm font-medium">{copy.noChanges}</p>
            {preference ? (
              <p className="mx-auto mt-1 max-w-md text-[13px] text-muted-foreground">
                {copy.preferenceUntouched}
              </p>
            ) : null}
          </div>
        )}
      </div>
    );
  const allOpen = files.every((file) => open.has(file.path));
  function toggle(path: string, next: boolean) {
    const paths = new Set(open);
    if (next) paths.add(path);
    else paths.delete(path);
    setOpen(paths);
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {refreshError}
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <span>{copy.filesChanged(files.length)}</span>
        <LineCounts files={files} />
        <Button
          type="button"
          size="sm"
          variant="link"
          onClick={() =>
            setOpen(new Set(allOpen ? [] : files.map((file) => file.path)))
          }
        >
          {allOpen ? copy.collapseAll : copy.expandAll}
        </Button>
        {download}
      </div>
      <ul className="flex flex-col divide-y border">
        {byFolder(files).map(([folder, inFolder]) => (
          <li key={folder} className="flex flex-col divide-y">
            {folder ? (
              <div className="flex items-center gap-2 bg-muted px-3 py-2 font-mono text-xs">
                <Folder aria-hidden="true" className="size-4" />
                <span className="min-w-0 flex-1 break-all">{folder}</span>
                <LineCounts files={inFolder} />
              </div>
            ) : null}
            <ul className="flex flex-col divide-y">
              {inFolder.map((file) => (
                <FileChange
                  key={file.path}
                  runId={runId}
                  attempt={attempt}
                  file={file}
                  open={open.has(file.path)}
                  onOpenChange={(next) => toggle(file.path, next)}
                />
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Files in the order git listed them, under the folder each sits in.
function byFolder(files: readonly ChangedFile[]) {
  const folders = new Map<string, ChangedFile[]>();
  for (const file of files) {
    const folder = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')));
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  return [...folders];
}

function LineCounts({ files }: { files: readonly ChangedFile[] }) {
  return (
    <PatchLineCounts
      added={files.reduce((total, file) => total + file.linesAdded, 0)}
      removed={files.reduce((total, file) => total + file.linesRemoved, 0)}
    />
  );
}

function FileChange({
  runId,
  attempt,
  file,
  open,
  onOpenChange,
}: {
  runId: string;
  attempt: number | undefined;
  file: ChangedFile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <li>
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="group/file flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 transition-transform group-data-[state=open]/file:rotate-90"
          />
          <Badge variant="label">{copy.fileStatus[file.status]}</Badge>
          <span className="min-w-0 font-mono text-xs break-all">
            {file.path.slice(file.path.lastIndexOf('/') + 1)}
          </span>
          {file.previousPath ? (
            <span className="text-xs text-muted-foreground">
              {copy.renamedFrom(file.previousPath)}
            </span>
          ) : null}
          <span className="ml-auto shrink-0">
            {file.binary ? (
              <span className="text-xs text-muted-foreground">
                {copy.binary}
              </span>
            ) : (
              <LineCounts files={[file]} />
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <FilePatch runId={runId} attempt={attempt} path={file.path} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function FilePatch({
  runId,
  attempt,
  path,
}: {
  runId: string;
  attempt: number | undefined;
  path: string;
}) {
  const patch = useRunDiffFile(runId, attempt, path);
  const retry = () => void patch.refetch();
  if (patch.isPending)
    return (
      <div role="status" className="flex flex-col gap-2 px-3 py-2">
        <span className="sr-only">{copy.loadingFilePatch}</span>
        <Skeleton aria-hidden="true" className="h-4 w-full" />
        <Skeleton aria-hidden="true" className="h-4 w-5/6" />
        <Skeleton aria-hidden="true" className="h-4 w-2/3" />
      </div>
    );
  if (hasBlockingQueryError(patch) || patch.data === undefined)
    return (
      <RequestError
        error={patch.error}
        message={readFailure(patch.error, copy.filePatchUnavailable)}
        retry={retry}
      />
    );
  return (
    <>
      {patch.isError ? (
        <RequestError
          error={patch.error}
          message={readFailure(patch.error, copy.filePatchUnavailable)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {typeof patch.data === 'string' ? (
        <PatchView patch={patch.data} />
      ) : (
        <p className="px-3 py-2 text-[13px] text-muted-foreground">
          {patch.data.unavailable}
        </p>
      )}
    </>
  );
}
