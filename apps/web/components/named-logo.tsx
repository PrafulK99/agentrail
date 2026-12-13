import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { cn } from '@agentrail/ui/lib/utils';
import { domainOf, logoDevUrl } from '../lib/logo-dev';
import { providerDomain } from '../lib/provider-domain';
import { AgentLogo } from '../features/simulations/agent-logo';

/** A model provider's mark from logo.dev, with the name's initial until it loads. */
export function ModelMark({
  names,
  label,
  className,
}: {
  names: readonly (string | null | undefined)[];
  label: string;
  className?: string | undefined;
}) {
  const domain = providerDomain(...names);
  return (
    <LogoMark
      src={domain ? logoDevUrl(domain, 64) : undefined}
      name={label}
      className={className}
    />
  );
}

/** A company's mark from logo.dev. A value that is not a website shows its initial. */
export function CompanyMark({
  name,
  domain,
  className,
}: {
  name: string;
  domain?: string | null | undefined;
  className?: string | undefined;
}) {
  const host = domain ? domainOf(domain) : undefined;
  return (
    <LogoMark
      src={host ? logoDevUrl(host, 64) : undefined}
      name={name}
      className={cn(
        'rounded-sm dark:[&_img]:bg-[var(--color-text-on-accent)] dark:[&_img]:p-px',
        className,
      )}
    />
  );
}

/** A model name with its provider's logo. */
export function ModelName({
  model,
  provider,
  className,
}: {
  model: string;
  provider?: string | null | undefined;
  className?: string | undefined;
}) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <ModelMark names={[provider, model]} label={model} />
      <span className="min-w-0 truncate">{model}</span>
    </span>
  );
}

/**
 * A host or company name. A domain is a website the person named, and gets
 * its logo. A recorded host is the words alone, so the name is not sent out.
 */
export function HostName({
  name,
  domain,
  className,
}: {
  name: string;
  domain?: string | null | undefined;
  className?: string | undefined;
}) {
  const host = domain ? domainOf(domain) : undefined;
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      {host ? <CompanyMark name={name} domain={host} /> : null}
      <span className="min-w-0 break-all">{name}</span>
    </span>
  );
}

/**
 * A name in a menu. A domain gets its logo; anything else stays the words
 * alone, so an internal key does not grow an empty mark.
 */
export function NamedChoiceLabel({
  name,
  domain,
}: {
  name: string;
  domain?: string | null | undefined;
}) {
  const host = domain ? domainOf(domain) : undefined;
  if (host === undefined) return name;
  return (
    <span className="inline-flex items-center gap-1.5">
      <CompanyMark name={name} domain={host} />
      <span>{name}</span>
    </span>
  );
}

type NamedPair = {
  agent: string;
  model: string;
  agentDisplayName?: string;
  modelDisplayName?: string;
  provider?: string | null | undefined;
};

/** An agent and the model it ran, each with its mark. */
export function PairNames({
  pair,
  className,
}: {
  pair: NamedPair;
  className?: string | undefined;
}) {
  const agentName = pair.agentDisplayName ?? pair.agent;
  const modelName = pair.modelDisplayName ?? pair.model;
  return (
    <span
      className={cn(
        'inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5',
        className,
      )}
    >
      <AgentLogo
        agent={pair.agent}
        provider={pair.provider ?? ''}
        className="size-4"
      />
      <span>{agentName}</span>
      <MetaSeparator />
      <ModelMark
        names={[pair.provider, pair.model, modelName]}
        label={modelName}
      />
      <span>{modelName}</span>
    </span>
  );
}
