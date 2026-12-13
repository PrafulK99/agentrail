import type { GetStartedStepId } from '@agentrail/contracts';
import {
  BookOpen,
  Bot,
  CodeXml,
  Gauge,
  Github,
  KeyRound,
  MessageSquare,
  RadioTower,
  Send,
  Server,
  Blocks,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';

/** What the step is, beside its status mark. Decorative: the title names it. */
const STEP_ICONS: Record<GetStartedStepId, LucideIcon> = {
  research: BookOpen,
  github: Github,
  every_request: RadioTower,
  browser_script: CodeXml,
  servers: Server,
  sign_in: KeyRound,
  mcp_calls: Blocks,
  readiness_scan: Gauge,
  feedback_setup: MessageSquare,
  test_report: Send,
  own_agent: Bot,
};

export function StepIcon({
  id,
  className,
}: {
  id: GetStartedStepId;
  className?: string;
}) {
  const Icon = STEP_ICONS[id];
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        'size-3.5 shrink-0 text-[var(--color-icon-secondary)]',
        className,
      )}
    />
  );
}
