'use client';

import { Copy, Download, X } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useReadinessFixPrompt,
  useReadinessSkillDownload,
} from '../../api/agent-readiness/mutations';
import { saveFile } from '../../lib/save-file';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { scanCopy as copy } from './copy';

// Makes one fix prompt for the findings given and copies it, with a toast
// either way.
function useCopyFixPrompt(scanId: string) {
  const prompt = useReadinessFixPrompt(scanId);
  return {
    pending: prompt.isPending,
    copy: (findingIds: readonly string[]) =>
      prompt.mutate(findingIds, {
        onSuccess: ({ prompt: text }) => {
          void navigator.clipboard.writeText(text).then(
            () => toast.success(copy.fixPromptCopied),
            () => toast.error(copy.fixPromptCopyFailed),
          );
        },
        onError: () => toast.error(copy.fixPromptFailed),
      }),
  };
}

// One check's fix prompt: every finding it recorded. A check with none has
// nothing to send, so it shows no button.
export function CheckFixPrompt({
  scanId,
  findingIds,
}: {
  scanId: string;
  findingIds: readonly string[];
}) {
  const prompt = useCopyFixPrompt(scanId);
  if (findingIds.length === 0) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="self-start"
      disabled={prompt.pending}
      onClick={() => prompt.copy(findingIds)}
    >
      <Copy aria-hidden="true" />
      {prompt.pending ? copy.copyingFixPrompt : copy.copyFixPrompt}
    </Button>
  );
}

// One fix prompt for the selected findings, copied for a coding agent, or the
// same as an agent skill to save. Both are made from what the scan recorded.
// Findings are selected across the checks and the other checks, so the bar
// stays in view at the foot of the page while any is selected.
export function FixActions({
  scanId,
  selected,
  onClear,
}: {
  scanId: string;
  selected: readonly string[];
  onClear: () => void;
}) {
  const prompt = useCopyFixPrompt(scanId);
  const skill = useReadinessSkillDownload(scanId);
  if (selected.length === 0) return null;
  function downloadSkill() {
    skill.mutate(selected, {
      onSuccess: (archive) => saveFile(archive, copy.skillFilename),
      onError: () => toast.error(copy.skillFailed),
    });
  }
  return (
    <div
      role="region"
      aria-label={copy.selection}
      className="sticky bottom-4 z-10 mx-auto flex w-fit items-center gap-3 border bg-popover py-2 pr-2 pl-4 shadow-sm"
    >
      <p className="text-[13px] font-semibold tabular-nums">
        {copy.selected(selected.length)}
      </p>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={prompt.pending}
        onClick={() => prompt.copy(selected)}
      >
        <Copy aria-hidden="true" />
        {prompt.pending ? copy.copyingFixPrompt : copy.copyFixPrompt}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={skill.isPending}
        onClick={downloadSkill}
      >
        <Download aria-hidden="true" />
        {skill.isPending ? copy.downloadingSkill : copy.downloadSkill}
      </Button>
      <InfoTip label={aboutLabel(copy.downloadSkill)}>
        {tooltips.readiness.downloadSkill}
      </InfoTip>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={copy.clearSelection}
        title={copy.clearSelection}
        onClick={onClear}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
