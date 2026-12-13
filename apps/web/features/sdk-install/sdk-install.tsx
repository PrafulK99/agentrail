'use client';

import type { JourneySourceKind } from '@agentrail/contracts';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { useOrganization } from '../../lib/organization-context';
import { useApiUrl } from '../journeys/api-url';
import { Copyable } from '../journeys/created-source';
import {
  browserModule,
  browserSnippet,
  sourceEnvironment,
  edgeMiddleware,
  edgeWorker,
  installCommand,
  ORIGIN_HOST_PLACEHOLDER,
  SDK_PACKAGES,
  SERVER_SDKS,
  serverEndpoint,
  VERCEL_FUNCTIONS_PACKAGE,
} from '../journeys/install';
import { journeysCopy } from '../journeys/copy';
import { sdkCopy as copy } from './copy';

// Values a person copies from what was shown once when the source was made.
const EDGE_SECRET = 'YOUR_EDGE_SECRET';
const SERVER_SECRET = 'YOUR_SERVER_SECRET';
const HASH_KEY = 'YOUR_HASH_KEY';

// The kinds a person installs from a kit; the others send on their own.
export type InstallableKind = Extract<
  JourneySourceKind,
  'browser' | 'edge' | 'node'
>;

export function installable(kind: JourneySourceKind): kind is InstallableKind {
  return kind === 'browser' || kind === 'edge' || kind === 'node';
}

/**
 * How to install one source, its blocks numbered in the order they are done:
 * a tab per place an edge or a browser source runs, and the backend SDKs for
 * a server source. A browser source's key is public, so its own is filled
 * in; a secret was shown once, so its place is named.
 */
export function InstallSteps({
  kind,
  publicKey,
}: {
  kind: InstallableKind;
  publicKey: string | null;
}) {
  const { workspace } = useOrganization();
  const api = useApiUrl();
  if (kind === 'browser') {
    const key = publicKey ?? copy.keyPlaceholder;
    return (
      <Tabs defaultValue="browser-tag" className="gap-4">
        <TabsList aria-label={copy.targets.label}>
          <TabsTrigger value="browser-tag">
            {copy.targets.browserTag}
          </TabsTrigger>
          <TabsTrigger value="browser-npm">
            {copy.targets.browserNpm}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="browser-tag" className="flex flex-col gap-3">
          <Copyable
            label={copy.numbered(1, copy.tag)}
            value={browserSnippet(api, key)}
          />
        </TabsContent>
        <TabsContent value="browser-npm" className="flex flex-col gap-3">
          <Copyable
            label={copy.numbered(1, copy.install)}
            value={installCommand(SDK_PACKAGES.browser)}
          />
          <Copyable
            label={copy.numbered(2, copy.start)}
            value={browserModule(api, key)}
          />
        </TabsContent>
      </Tabs>
    );
  }
  if (kind === 'node')
    return (
      <div className="flex flex-col gap-3">
        {SERVER_SDKS.map((sdk) => (
          <Copyable
            key={sdk.id}
            label={copy.numbered(
              1,
              copy.serverInstall(journeysCopy.serverSdks[sdk.id]),
            )}
            value={sdk.install}
          />
        ))}
        <Copyable
          label={copy.numbered(2, copy.serverEnvironment)}
          value={sourceEnvironment(SERVER_SECRET, HASH_KEY)}
        />
        <Copyable
          label={copy.numbered(3, copy.serverEndpoint)}
          value={serverEndpoint(api)}
        />
      </div>
    );
  return (
    <Tabs defaultValue="cloudflare" className="gap-4">
      <TabsList aria-label={copy.targets.label}>
        <TabsTrigger value="cloudflare">{copy.targets.cloudflare}</TabsTrigger>
        <TabsTrigger value="vercel">{copy.targets.vercel}</TabsTrigger>
      </TabsList>
      <TabsContent value="cloudflare" className="flex flex-col gap-3">
        <Copyable
          label={copy.numbered(1, copy.install)}
          value={installCommand(SDK_PACKAGES.edge)}
        />
        <Copyable
          label={copy.numbered(2, copy.environment)}
          value={sourceEnvironment(EDGE_SECRET, HASH_KEY)}
        />
        <Copyable
          label={copy.numbered(3, copy.worker)}
          value={edgeWorker(api, workspace.normalizedDomain)}
        />
      </TabsContent>
      <TabsContent value="vercel" className="flex flex-col gap-3">
        <Copyable
          label={copy.numbered(1, copy.install)}
          value={installCommand(SDK_PACKAGES.edge, VERCEL_FUNCTIONS_PACKAGE)}
        />
        <Copyable
          label={copy.numbered(2, copy.environment)}
          value={sourceEnvironment(EDGE_SECRET, HASH_KEY)}
        />
        <Copyable
          label={copy.numbered(3, copy.middleware)}
          value={edgeMiddleware(api, workspace.normalizedDomain)}
        />
        <p className="text-[13px] text-muted-foreground">
          {journeysCopy.edgeMiddlewareHint(ORIGIN_HOST_PLACEHOLDER)}
        </p>
      </TabsContent>
    </Tabs>
  );
}
