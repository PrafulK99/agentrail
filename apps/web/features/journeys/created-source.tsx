'use client';

import { useState, type ReactNode } from 'react';
import type { JourneySourceCreated } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { useOrganization } from '../../lib/organization-context';
import { useApiUrl } from './api-url';
import { journeysCopy as copy } from './copy';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { journeySetupCopy } from './setup-copy';
import { SetupSteps } from './setup-steps';
import {
  browserSnippet,
  sourceEnvironment,
  edgeMiddleware,
  edgeWorker,
  firstPartyOrigins,
  hashKeyEnvironment,
  installCommand,
  ORIGIN_HOST_PLACEHOLDER,
  SDK_PACKAGES,
  SERVER_SDKS,
  serverEndpoint,
  VERCEL_FUNCTIONS_PACKAGE,
} from './install';

// The one time a new source's key or secret is shown.
export function CreatedSourceDialog({
  open = true,
  source,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  source: JourneySourceCreated;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  return (
    <ShownOnceDialog open={open} restoreFocus={restoreFocus}>
      {source.hashKey === null ? (
        <BrowserSnippet publicKey={source.secret} onClose={onClose} />
      ) : source.kind === 'node' ? (
        <ServerSecret
          secret={source.secret}
          hashKey={source.hashKey}
          onClose={onClose}
        />
      ) : (
        <EdgeSecret
          secret={source.secret}
          hashKey={source.hashKey}
          onClose={onClose}
        />
      )}
    </ShownOnceDialog>
  );
}

// The workspace's new hash key, in place of the one it replaced.
export function ReplacedHashKeyDialog({
  open = true,
  hashKey,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  hashKey: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  return (
    <ShownOnceDialog open={open} restoreFocus={restoreFocus}>
      <DialogHeader>
        <DialogTitle>{copy.replacedHashKeyTitle}</DialogTitle>
        <DialogDescription>{copy.replacedHashKeyBody}</DialogDescription>
      </DialogHeader>
      <Copyable label={copy.hashKeyLabel} value={hashKey} />
      <Copyable label={copy.envLabel} value={hashKeyEnvironment(hashKey)} />
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {copy.hashKeyDone}
        </Button>
      </DialogFooter>
    </ShownOnceDialog>
  );
}

// Only its own button closes it, so nothing is lost to a stray Escape;
// closing resets the mutation that holds what it shows, so nothing on the
// page keeps it.
function ShownOnceDialog({
  open,
  restoreFocus,
  children,
}: {
  open: boolean;
  restoreFocus: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open}>
      <DialogContent
        presentation="focused"
        showCloseButton={false}
        className="sm:max-w-2xl"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function BrowserSnippet({
  publicKey,
  onClose,
}: {
  publicKey: string;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const { origins, invalid } = firstPartyOrigins(typed);
  const apiUrl = useApiUrl();
  const snippet = browserSnippet(apiUrl, publicKey, origins);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{copy.snippetTitle}</DialogTitle>
        <DialogDescription>{copy.snippetBody}</DialogDescription>
      </DialogHeader>
      <SetupSteps current={2} />
      <Copyable label={copy.snippetLabel} value={snippet} />
      <Field data-invalid={invalid.length > 0}>
        <FieldLabel htmlFor="journey-first-party">{copy.firstParty}</FieldLabel>
        <Input
          id="journey-first-party"
          controlSize="compact"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          placeholder={copy.firstPartyPlaceholder}
          value={typed}
          aria-invalid={invalid.length > 0}
          aria-describedby={
            invalid.length > 0
              ? 'journey-first-party-error'
              : 'journey-first-party-hint'
          }
          onChange={(event) => setTyped(event.target.value)}
        />
        <FieldDescription id="journey-first-party-hint">
          {copy.firstPartyHint}
        </FieldDescription>
        {invalid.length > 0 ? (
          <FieldError id="journey-first-party-error">
            {copy.invalidOrigins(invalid.join(', '))}
          </FieldError>
        ) : null}
      </Field>
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {copy.snippetDone}
        </Button>
      </DialogFooter>
    </>
  );
}

function EdgeSecret({
  secret,
  hashKey,
  onClose,
}: {
  secret: string;
  hashKey: string;
  onClose: () => void;
}) {
  const { workspace } = useOrganization();
  const host = workspace.normalizedDomain;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{copy.edgeSecretTitle}</DialogTitle>
        <DialogDescription>{copy.edgeSecretBody}</DialogDescription>
      </DialogHeader>
      <SetupSteps current={2} />
      <Copyable label={copy.secretLabel} value={secret} />
      <Copyable label={copy.hashKeyLabel} value={hashKey} />
      <Copyable
        label={copy.envLabel}
        value={sourceEnvironment(secret, hashKey)}
      />
      <EdgePlatformTabs host={host} />
      <p className="text-sm text-muted-foreground">
        {journeySetupCopy.confirmEvent}
      </p>
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {copy.edgeDone}
        </Button>
      </DialogFooter>
    </>
  );
}

// A tab per platform the edge runs on: what to install, and its example.
function EdgePlatformTabs({ host }: { host: string }) {
  const apiUrl = useApiUrl();
  return (
    <Tabs defaultValue="cloudflare" className="gap-3">
      <TabsList aria-label={copy.edgePlatformsLabel}>
        <TabsTrigger value="cloudflare">
          {copy.edgePlatforms.cloudflare}
        </TabsTrigger>
        <TabsTrigger value="vercel">{copy.edgePlatforms.vercel}</TabsTrigger>
      </TabsList>
      <TabsContent value="cloudflare" className="flex flex-col gap-3">
        <Copyable
          label={copy.edgeInstallLabel}
          value={installCommand(SDK_PACKAGES.edge)}
        />
        <Copyable
          label={copy.edgeExampleLabel}
          value={edgeWorker(apiUrl, host)}
        />
      </TabsContent>
      <TabsContent value="vercel" className="flex flex-col gap-3">
        <Copyable
          label={copy.edgeInstallLabel}
          value={installCommand(SDK_PACKAGES.edge, VERCEL_FUNCTIONS_PACKAGE)}
        />
        <Copyable
          label={copy.edgeMiddlewareLabel}
          value={edgeMiddleware(apiUrl, host)}
        />
        <p className="text-sm text-muted-foreground">
          {copy.edgeMiddlewareHint(ORIGIN_HOST_PLACEHOLDER)}
        </p>
      </TabsContent>
    </Tabs>
  );
}

function ServerSecret({
  secret,
  hashKey,
  onClose,
}: {
  secret: string;
  hashKey: string;
  onClose: () => void;
}) {
  const apiUrl = useApiUrl();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{copy.serverSecretTitle}</DialogTitle>
        <DialogDescription>{copy.serverSecretBody}</DialogDescription>
      </DialogHeader>
      <SetupSteps current={2} />
      <Copyable label={copy.secretLabel} value={secret} />
      <Copyable label={copy.hashKeyLabel} value={hashKey} />
      <Copyable
        label={copy.envLabel}
        value={sourceEnvironment(secret, hashKey)}
      />
      <Copyable
        label={copy.serverEndpointLabel}
        value={serverEndpoint(apiUrl)}
        tip={tooltips.journeys.collectorEndpoint}
      />
      <ServerSdkTabs />
      <p className="text-sm text-muted-foreground">
        {journeySetupCopy.confirmEvent}
      </p>
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {copy.serverDone}
        </Button>
      </DialogFooter>
    </>
  );
}

// A tab per backend SDK: how it is installed, and the guide that sets it up.
export function ServerSdkTabs() {
  return (
    <Tabs defaultValue={SERVER_SDKS[0].id} className="gap-3">
      <TabsList aria-label={copy.serverSdksLabel}>
        {SERVER_SDKS.map((sdk) => (
          <TabsTrigger key={sdk.id} value={sdk.id}>
            {copy.serverSdks[sdk.id]}
          </TabsTrigger>
        ))}
      </TabsList>
      {SERVER_SDKS.map((sdk) => (
        <TabsContent
          key={sdk.id}
          value={sdk.id}
          className="flex flex-col gap-3"
        >
          <Copyable
            label={copy.serverInstallLabel(copy.serverSdks[sdk.id])}
            value={sdk.install}
          />
          <a
            href={sdk.guide}
            target="_blank"
            rel="noreferrer"
            className="self-start text-sm font-medium underline-offset-2 hover:underline"
          >
            {copy.serverGuide(copy.serverSdks[sdk.id])}
          </a>
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function Copyable({
  label,
  value,
  tip,
}: {
  label: string;
  value: string;
  tip?: string;
}) {
  return (
    <CopyBlock label={label} tip={tip}>
      <pre
        aria-label={label}
        className="max-h-56 min-w-0 flex-1 overflow-auto font-mono text-xs break-all whitespace-pre-wrap"
      >
        {value}
      </pre>
      <CopyButton value={value} labels={copy.copyLabels(label.toLowerCase())} />
    </CopyBlock>
  );
}

function CopyBlock({
  label,
  tip,
  children,
}: {
  label: string;
  tip: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </span>
      <span className="flex items-start gap-2 border p-2">{children}</span>
    </div>
  );
}
