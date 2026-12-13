import type { ReactNode } from 'react';
import { cn } from '@agentrail/ui/lib/utils';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { providerDomain } from '../../lib/provider-domain';
import { ProviderLogo } from './provider-logo';

// The marks shipped with the app, by the catalogue's agent id. Their source
// and licence are in public/agents/NOTICE.md.
const AGENT_MARKS: Readonly<Record<string, string>> = {
  'claude-code': '/agents/claude-code.svg',
  codex: '/agents/codex.svg',
  opencode: '/agents/opencode.svg',
  cursor: '/agents/cursor.svg',
  antigravity: '/agents/antigravity.svg',
  'grok-build': '/agents/grok-build.svg',
  pi: '/agents/pi.svg',
  openclaw: '/agents/openclaw.svg',
  openai: '/agents/openai.svg',
  perplexity: '/agents/perplexity.svg',
};

const NAMED_AGENTS: readonly (readonly [RegExp, string])[] = [
  [/claude/i, 'claude-code'],
  [/codex/i, 'codex'],
  [/chatgpt|openai|\bgpt\b/i, 'openai'],
  [/cursor/i, 'cursor'],
  [/perplexity/i, 'perplexity'],
  [/open[ -]?code/i, 'opencode'],
  [/antigravity/i, 'antigravity'],
  [/grok[ -]?build/i, 'grok-build'],
  [/\bpi\b/i, 'pi'],
  [/open[ -]?claw/i, 'openclaw'],
];

const monochrome = new Set(['cursor', 'openai', 'opencode', 'grok-build']);

/**
 * The coding agent's own mark. An agent without one shows its model
 * provider's instead. Decorative, as every mark is: whoever shows it names
 * the agent in text too.
 */
export function AgentLogo({
  agent,
  provider,
  className,
  fallback = null,
}: {
  agent: string;
  provider: string;
  className?: string | undefined;
  fallback?: ReactNode;
}) {
  const id =
    NAMED_AGENTS.find(([pattern]) => pattern.test(agent))?.[1] ?? agent;
  const src = Object.hasOwn(AGENT_MARKS, id) ? AGENT_MARKS[id] : undefined;
  if (src !== undefined) {
    return (
      <LogoMark
        src={src}
        name={agent}
        className={cn(
          monochrome.has(id) && 'dark:[&_img]:invert',
          id === 'codex' && 'rounded-sm',
          className,
        )}
      />
    );
  }
  const fallbackProvider = provider || (providerDomain(agent) ? agent : '');
  if (fallbackProvider === '') return fallback;
  return <ProviderLogo provider={fallbackProvider} className={className} />;
}
