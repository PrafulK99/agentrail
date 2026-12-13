import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { logoDevUrl } from '../../lib/logo-dev';
import { providerDomain } from '../../lib/provider-domain';

/**
 * A model provider's mark. Without a logo.dev key, or for a provider it has
 * no domain for, the provider's initial stands in.
 */
export function ProviderLogo({
  provider,
  className,
}: {
  provider: string;
  className?: string | undefined;
}) {
  const domain = providerDomain(provider);
  const src = domain ? logoDevUrl(domain, 32) : undefined;
  return <LogoMark src={src} name={provider} className={className} />;
}
