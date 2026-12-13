import type { FeedbackProject } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { feedbackCopy as copy } from './copy';

// A suspension outranks the project's own status: it refuses reports either
// way, and only Agentrail can lift it.
export function ProjectState({
  project,
}: {
  project: Pick<FeedbackProject, 'status' | 'suspended' | 'signedOnly'>;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {project.suspended ? (
        <StatusPill tone="error">{copy.suspended}</StatusPill>
      ) : project.status === 'paused' ? (
        <StatusPill tone="warning">{copy.paused}</StatusPill>
      ) : (
        <StatusPill tone="success">{copy.accepting}</StatusPill>
      )}
      {project.signedOnly ? (
        <>
          <Badge variant="outline">{copy.signedOnly}</Badge>
          <InfoTip label={aboutLabel(copy.signedOnly)}>
            {tooltips.feedback.signedOnly}
          </InfoTip>
        </>
      ) : null}
    </span>
  );
}
