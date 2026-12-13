import type { LucideIcon } from 'lucide-react';
import {
  AppWindow,
  Bot,
  Box,
  Braces,
  CircleHelp,
  CreditCard,
  Globe,
  Lock,
  Shield,
  Sparkles,
  UserRound,
  Waypoints,
} from 'lucide-react';
import type {
  JourneyActor,
  JourneyStep,
  JourneySurface,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { cn } from '@agentrail/ui/lib/utils';
import { McpIcon } from '../../components/protocol-icons';
import { AgentLogo } from '../simulations/agent-logo';
import { HostName, ModelMark } from '../../components/named-logo';
import { journeysCopy as copy } from './copy';
import { actorName } from './present';

// DB-IP's free database is licensed on condition that it is credited, with a
// link, wherever a location it gave is shown.
export function DbIpCredit({ className }: { className?: string }) {
  return (
    <a
      className={cn('text-xs text-muted-foreground underline', className)}
      href="https://db-ip.com"
      target="_blank"
      rel="noreferrer"
    >
      {copy.dbIpCredit}
    </a>
  );
}

const SURFACE_ICON: Record<JourneySurface, LucideIcon> = {
  edge: Globe,
  firewall: Shield,
  browser: AppWindow,
  http: Braces,
  mcp: McpIcon,
  a2a: Waypoints,
  genai: Sparkles,
  auth: Lock,
  payment: CreditCard,
  custom: Box,
};

export function ActorMark({
  actor,
  className,
}: {
  actor: JourneyActor;
  className?: string;
}) {
  if (actor.kind === 'person') {
    return (
      <UserRound
        aria-hidden="true"
        className={cn('size-4 shrink-0', className)}
      />
    );
  }
  if (actor.kind === 'unknown') {
    return (
      <CircleHelp
        aria-hidden="true"
        className={cn('size-4 shrink-0 text-muted-foreground', className)}
      />
    );
  }
  return (
    <AgentLogo
      agent={actor.name ?? ''}
      provider=""
      className={className}
      fallback={
        <Bot aria-hidden="true" className={cn('size-4 shrink-0', className)} />
      }
    />
  );
}

export function SurfaceGlyph({
  surface,
  className,
}: {
  surface: JourneySurface;
  className?: string;
}) {
  const Icon = SURFACE_ICON[surface];
  return (
    <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
  );
}

// Who walked a journey: the agent's or program's own name where it gave one,
// what that makes it beneath with whether a person's account was used, and
// how that is known.
export function ActorSummary({ actor }: { actor: JourneyActor }) {
  const name = actorName(actor);
  // A person is never named; any other kind but unknown says what it is.
  const named =
    actor.kind === 'unknown' ? copy.unknownClient : copy.actor(actor.kind);
  // A verified person's own account goes without saying.
  const verifiedPerson = actor.kind === 'person' && actor.basis === 'verified';
  const beneath = [
    ...(actor.name === null ? [] : [named]),
    ...(actor.signedIn && !verifiedPerson ? [copy.signedIn] : []),
  ];
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="truncate font-medium">{name}</span>
        {actor.basis ? <BasisBadge basis={actor.basis} /> : null}
      </span>
      {beneath.length > 0 ? (
        <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {beneath.map((part, index) => (
            <span key={part} className="inline-flex items-center gap-x-1.5">
              {index > 0 ? <MetaSeparator /> : null}
              {part}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

// A harness or a model, with how it is known.
export function KnownBy({
  name,
  basis,
  mark,
}: {
  name: string;
  basis: NonNullable<JourneyActor['basis']>;
  mark?: 'model';
}) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {mark === 'model' ? <ModelMark names={[name]} label={name} /> : null}
      <span className="truncate">{name}</span>
      <Badge variant={basis === 'verified' ? 'success' : 'outline'}>
        {copy.knownBy(basis)}
      </Badge>
    </span>
  );
}

function BasisBadge({ basis }: { basis: NonNullable<JourneyActor['basis']> }) {
  return (
    <Badge variant={basis === 'verified' ? 'success' : 'outline'}>
      {copy.basis(basis)}
    </Badge>
  );
}

// How a step is in its journey; a verified one by which proof, an inferred
// one by how sure the model is.
export function StepEvidence({
  step,
}: {
  step: Pick<
    JourneyStep,
    'evidence' | 'joinedBy' | 'confidence' | 'diagnostic'
  >;
}) {
  if (step.diagnostic)
    return <Badge variant="outline">{copy.diagnostic}</Badge>;
  const variant =
    step.evidence === 'verified'
      ? 'success'
      : step.evidence === 'inferred'
        ? 'warning'
        : step.evidence === 'ambiguous'
          ? 'error'
          : 'outline';
  const detail =
    step.evidence === 'inferred' || step.evidence === 'ambiguous'
      ? copy.confidence(step.confidence)
      : step.evidence === 'anchor'
        ? copy.anchorDetail
        : step.joinedBy === null
          ? null
          : copy.joinedBy(step.joinedBy);
  return (
    <span className="flex flex-col gap-0.5">
      <Badge variant={variant}>{copy.evidenceLabel(step.evidence)}</Badge>
      {detail ? (
        <span className="text-xs text-muted-foreground">{detail}</span>
      ) : null}
    </span>
  );
}

const DRIVER_ICON: Record<
  NonNullable<JourneyStep['driver']>['kind'],
  LucideIcon
> = {
  agent: Bot,
  person: UserRound,
  unknown: CircleHelp,
};

// Who drove a page view, from how the page was used, and why the rule says
// so; nothing for a step that is no page view or recorded nothing.
export function StepDriver({ driver }: { driver: JourneyStep['driver'] }) {
  if (driver === null)
    return <span className="text-muted-foreground">{copy.none}</span>;
  const Icon = DRIVER_ICON[driver.kind];
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span
        className={cn(
          'inline-flex items-center gap-1.5 text-xs font-medium',
          driver.kind === 'unknown' && 'text-muted-foreground',
        )}
      >
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {copy.driverLabel(driver.kind)}
      </span>
      <span className="text-xs text-muted-foreground">
        {copy.driverHint(driver)}
      </span>
    </span>
  );
}

// Where the driver of this step's tab changed: a person's session software
// took over, or the other way round.
export function handoffLine(step: Pick<JourneyStep, 'driver'>): string | null {
  const driver = step.driver;
  if (driver === null || driver.changedFrom === null) return null;
  return copy.handoff(driver.changedFrom, driver.kind);
}

export function Surfaces({
  surfaces,
}: {
  surfaces: readonly JourneySurface[];
}) {
  return (
    <span className="flex flex-wrap gap-1">
      {surfaces.map((surface) => (
        <Badge key={surface} variant="label">
          {copy.surfaceLabel(surface)}
        </Badge>
      ))}
    </span>
  );
}

// A request's method and path, its host beside it and its status after.
export function RequestLine({ http }: { http: JourneyStep['http'] }) {
  if (http === null) return null;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-mono text-xs">
        <span className="font-semibold">{http.method}</span> {http.path}
        {http.status === null ? null : (
          <span
            className={
              http.status >= 400
                ? 'text-[var(--color-text-danger)]'
                : 'text-muted-foreground'
            }
          >
            {' '}
            {http.status}
          </span>
        )}
      </span>
      <span className="truncate text-xs text-muted-foreground">
        <HostName name={http.host} />
      </span>
    </span>
  );
}
