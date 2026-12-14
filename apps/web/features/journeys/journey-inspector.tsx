'use client';

import { useState, type ReactNode } from 'react';
import { ArrowRight, Check, CircleHelp, Link2, X } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import type { JourneyVisualLink } from '@agentrail/contracts';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';
import { bytesLabel, dateTime, durationLabel, elapsed } from './format';
import {
  tracePlacement,
  gapBefore,
  type ObservedJourneyView,
  type ObservedStep,
} from './journey-view';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { PlacementBadge } from './placement-badge';
import { HostName } from '../../components/named-logo';
import { DbIpCredit, StepDriver, SurfaceGlyph, handoffLine } from './parts';

export function JourneyInspector({
  view,
  eventId,
  onSelect,
}: {
  view: ObservedJourneyView;
  eventId: string | null;
  onSelect: (id: string) => void;
}) {
  const event = eventId === null ? undefined : view.byId.get(eventId);
  return (
    // Keeps a long panel inside the screen and clear of Ask Coon's floating
    // bottom-right launcher, so the page scroll can pin it without overlap.
    <aside
      aria-label={copy.inspector}
      className="min-w-0 self-start overflow-y-auto rounded-lg border bg-background xl:sticky xl:top-0 xl:max-h-[calc(100dvh-5.5rem-var(--ask-coon-clearance,5.5rem)-var(--app-banner-height,0px))]"
    >
      <div className="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold">
        <CircleHelp
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
        {copy.inspector}
      </div>
      {event ? (
        <InspectedEvent
          key={event.step.eventId}
          view={view}
          event={event}
          onSelect={onSelect}
        />
      ) : (
        <p className="p-5 text-sm leading-6 text-muted-foreground">
          {copy.selectEvent}
        </p>
      )}
    </aside>
  );
}

/**
 * Whether a model placed the step, so its estimate is the model's: an
 * inferred link on its path, or an inferred placement that no nested call
 * made (a server's untraced call joined the request it ran inside, and no
 * model weighed it).
 */
function modelPlaced(
  step: ObservedStep['step'],
  links: readonly Pick<JourneyVisualLink, 'rule'>[],
): boolean {
  return (
    links.some((link) => link.rule === 'inferred') ||
    (step.context.placement === 'inferred' &&
      !links.some((link) => link.rule === 'nested_call'))
  );
}

function InspectedEvent({
  view,
  event,
  onSelect,
}: {
  view: ObservedJourneyView;
  event: ObservedStep;
  onSelect: (id: string) => void;
}) {
  const { step } = event;
  const [shownLinks, setShownLinks] = useState(10);
  const [shownPath, setShownPath] = useState(10);
  const path = tracePlacement(view, step.eventId);
  const connections = view.linksByEvent.get(step.eventId) ?? [];
  const ambiguity = view.inspection.visualization.ambiguities.find(
    (item) => item.eventId === step.eventId,
  );
  return (
    <div className="divide-y">
      <div className="flex flex-col gap-3 p-4">
        <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{copy.eventNumber(event.index)}</span>
          <span className="font-mono">
            +{elapsed(view.inspection.visualization.startedAt, step.at)}
          </span>
        </p>
        <h3 className="flex items-center gap-1 break-words text-base leading-6 font-semibold">
          {event.label}
          {tooltips.stepKind[step.kind] === undefined ? null : (
            <InfoTip label={aboutLabel(event.label)}>
              {tooltips.stepKind[step.kind]}
            </InfoTip>
          )}
        </h3>
        <div className="flex flex-wrap gap-2">
          <PlacementBadge
            placement={step.context.placement}
            diagnostic={step.diagnostic}
          />
          <InfoTip label={aboutLabel(copy.placementLabel)}>
            {tooltips.stepLinks}
          </InfoTip>
          {!step.diagnostic && step.context.isAnchor ? (
            <>
              <Badge variant="outline">{copy.anchor}</Badge>
              <InfoTip label={aboutLabel(copy.anchor)}>
                {tooltips.glossary.anchor}
              </InfoTip>
            </>
          ) : null}
        </div>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <SurfaceGlyph surface={step.surface} />
          {journeysCopy.surfaceLabel(step.surface)} ·{' '}
          {copy.sameGroup(step.context.layer)}
          <InfoTip label={aboutLabel(copy.sameGroup(step.context.layer))}>
            {copy.sameGroupHint}
          </InfoTip>
        </span>
      </div>
      <Section title={copy.why}>
        <p className="text-sm leading-6">
          {step.diagnostic
            ? journeysCopy.diagnosticHint
            : step.context.isAnchor
              ? `${copy.anchorPlacement} ${copy.anchorBasis(view.inspection.visualization.anchor.basis)}`
              : copy.placementHint(step.context.placement)}
        </p>
        {!step.diagnostic &&
        step.context.isAnchor &&
        step.context.placement === 'ambiguous' ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {copy.placementHint('ambiguous')}
          </p>
        ) : null}
        {!step.diagnostic && modelPlaced(step, path.links) ? (
          <p className="flex items-center gap-1 text-xs leading-5 font-medium">
            {copy.modelEstimate(step.confidence)}
            <InfoTip label={aboutLabel(copy.modelEstimate(step.confidence))}>
              {copy.estimateHint}
            </InfoTip>
          </p>
        ) : null}
        {ambiguity ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {copy.alternatives(ambiguity.alternatives)}
          </p>
        ) : null}
        {step.context.externalLinks > 0 ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {copy.external(step.context.externalLinks)}
          </p>
        ) : null}
        {path.links.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h4 className="text-xs font-medium">{copy.path}</h4>
            <ol className="flex flex-col gap-2">
              {path.links.slice(0, shownPath).map((link) => (
                <li key={link.id} className="flex items-center gap-2 text-xs">
                  <Link2
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="inline-flex flex-wrap items-center gap-x-1.5">
                    {copy.rule(link.rule)}
                    <MetaSeparator />
                    {copy.status(link.status)}
                  </span>
                </li>
              ))}
            </ol>
            {path.links.length > shownPath ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShownPath((count) => count + 10)}
              >
                {journeysCopy.moreEvidence}
              </Button>
            ) : null}
          </div>
        ) : null}
        {!path.complete ? <IncompletePath unread={path.unread} /> : null}
      </Section>
      <OrderingDetails view={view} eventId={step.eventId} />
      <RecordedDetails step={step} />
      <TimingDetails view={view} event={event} />
      <Section title={copy.connections}>
        {connections.length === 0 ? (
          <p className="text-xs text-muted-foreground">{copy.noLinks}</p>
        ) : (
          connections
            .slice(0, shownLinks)
            .map((link) => (
              <Connection
                key={link.id}
                link={link}
                view={view}
                eventId={step.eventId}
                onSelect={onSelect}
              />
            ))
        )}
        {connections.length > shownLinks ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShownLinks((count) => count + 10)}
          >
            {journeysCopy.moreEvidence}
          </Button>
        ) : null}
      </Section>
    </div>
  );
}

function IncompletePath({ unread }: { unread: boolean }) {
  return (
    <p className="text-xs leading-5 text-muted-foreground">
      {unread ? copy.pathUnread : copy.noPath}
    </p>
  );
}

function TimingDetails({
  view,
  event,
}: {
  view: ObservedJourneyView;
  event: ObservedStep;
}) {
  const { step } = event;
  const gap = gapBefore(view, event);
  return (
    <Section title={copy.timing}>
      <dl className="flex flex-col gap-3">
        {gap === null ? null : (
          <Field label={copy.gapBefore}>
            {view.steps.length < view.inspection.journey.steps
              ? copy.gapAmongRead(durationLabel(gap.end - gap.start))
              : copy.gap(durationLabel(gap.end - gap.start))}
          </Field>
        )}
        <Field label={copy.correctedAt}>
          <ExactTime at={step.at} />
        </Field>
        <Field label={copy.sourceAt}>
          <ExactTime at={step.context.sourceAt} />
        </Field>
        <Field label={copy.receivedAt}>
          <ExactTime at={step.context.receivedAt} />
        </Field>
        <Field label={copy.clock}>
          {step.context.clock.offsetMs === null
            ? copy.clockBasis(step.context.clock.basis)
            : `${copy.offset(step.context.clock.offsetMs)} · ${copy.clockBasis(step.context.clock.basis)}`}
        </Field>
      </dl>
    </Section>
  );
}

function OrderingDetails({
  view,
  eventId,
}: {
  view: ObservedJourneyView;
  eventId: string;
}) {
  const [shownOrder, setShownOrder] = useState(10);
  const ordering = view.orderByEvent.get(eventId) ?? [];
  return (
    <>
      {' '}
      {ordering.length > 0 ? (
        <Section title={copy.ordering}>
          {ordering.slice(0, shownOrder).map((edge) => (
            <p
              key={`${edge.from}:${edge.to}`}
              className="text-xs leading-5 text-muted-foreground"
            >
              {edge.basis === 'causal' ? copy.causalOrder : copy.timeOrder}:{' '}
              {view.byId.get(edge.from)?.label} →{' '}
              {view.byId.get(edge.to)?.label}
            </p>
          ))}
          {ordering.length > shownOrder ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setShownOrder((count) => count + 10)}
            >
              {journeysCopy.moreEvidence}
            </Button>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}

function RecordedDetails({ step }: { step: ObservedStep['step'] }) {
  const handoff = handoffLine(step);
  return (
    <Section title={copy.recording}>
      <dl className="flex flex-col gap-3">
        <Field label={copy.service}>{step.service}</Field>
        <Field label={copy.location}>
          <span title={copy.locationHint}>
            {step.location
              ? [
                  step.location.city,
                  step.location.region,
                  step.location.country,
                ]
                  .filter(Boolean)
                  .join(', ') || copy.unknown
              : copy.unknown}
          </span>
          {step.location?.source === 'dbip' ? (
            <DbIpCredit className="block" />
          ) : null}
        </Field>
        {step.http ? (
          <>
            <Field label={copy.request}>
              <span className="inline-flex flex-wrap items-center gap-1.5 break-all font-mono text-xs">
                <span className="font-semibold">{step.http.method}</span>
                <HostName name={step.http.host} />
                <span>{step.http.path}</span>
              </span>
            </Field>
            <Field label={copy.response} tip={tooltips.glossary.httpStatus}>
              {step.http.status ?? copy.unknown}
            </Field>
          </>
        ) : null}
        <CallDetails step={step} />
        <Field label={copy.duration}>
          {step.durationMs === null
            ? copy.noDuration
            : durationLabel(step.durationMs)}
        </Field>
        {step.client !== null ? (
          <Field label={copy.client}>{step.client}</Field>
        ) : null}
        {step.userAgent !== null ? (
          <Field label={copy.userAgent}>
            <span className="break-all font-mono text-xs">
              {step.userAgent}
            </span>
          </Field>
        ) : null}
        {step.context.signature !== null ? (
          <Field label={copy.identity}>
            {copy.signature(step.context.signature.outcome)} ·{' '}
            {step.context.signature.agent}
          </Field>
        ) : null}
        {step.context.registration !== null ? (
          <Field label={copy.milestone}>
            {copy.phase(step.context.registration.phase)}
          </Field>
        ) : null}
        {step.driver !== null ? (
          <Field label={journeysCopy.driver} tip={tooltips.glossary.driver}>
            <div className="flex flex-col gap-1.5">
              <StepDriver driver={step.driver} />
              {handoff !== null ? (
                <p className="text-xs leading-5 text-muted-foreground">
                  {handoff}
                </p>
              ) : null}
            </div>
          </Field>
        ) : null}
        <Field label={copy.rawId}>
          <span className="flex items-center gap-1">
            <span className="min-w-0 break-all font-mono text-xs">
              {step.eventId}
            </span>
            <CopyButton value={step.eventId} labels={copy.copyId} />
          </span>
        </Field>
      </dl>
    </Section>
  );
}

// What an MCP call called and how big its bodies were, where recorded.
function CallDetails({ step }: { step: ObservedStep['step'] }) {
  const sizes = step.http;
  return (
    <>
      {sizes !== null &&
      (sizes.requestBytes != null || sizes.responseBytes != null) ? (
        <Field label={copy.sizes}>
          {copy.sizesLine(
            sizes.requestBytes == null
              ? copy.unknown
              : bytesLabel(sizes.requestBytes),
            sizes.responseBytes == null
              ? copy.unknown
              : bytesLabel(sizes.responseBytes),
          )}
        </Field>
      ) : null}
      {step.mcp != null ? (
        <Field label={copy.mcpCall(step.mcp.method)}>
          <span className="break-all font-mono text-xs">{step.mcp.name}</span>
          <span className="block text-xs text-muted-foreground">
            {copy.mcpResult(step.mcp.failed)}
          </span>
        </Field>
      ) : null}
    </>
  );
}

function Connection({
  link,
  view,
  eventId,
  onSelect,
}: {
  link: JourneyVisualLink;
  view: ObservedJourneyView;
  eventId: string;
  onSelect: (id: string) => void;
}) {
  const other = view.byId.get(link.from === eventId ? link.to : link.from);
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-xs">
      <p className="flex flex-wrap items-center gap-x-1.5 font-medium">
        <span>{copy.rule(link.rule)}</span>
        <MetaSeparator />
        <span>{copy.status(link.status)}</span>
      </p>
      <p className="text-muted-foreground">
        {link.causal ? copy.causal : copy.noncausal}
      </p>
      {link.estimate !== null ? (
        <p className="text-muted-foreground">
          {copy.modelEstimate(link.estimate)}
        </p>
      ) : null}
      {link.checks.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {link.checks.map((check, index) => (
            <li
              key={`${check.name}:${index}`}
              className="flex items-start gap-1.5"
            >
              {check.passed ? (
                <Check
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-[var(--color-text-success)]"
                />
              ) : (
                <X
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-destructive"
                />
              )}
              <span>
                <span className="sr-only">
                  {check.passed ? copy.passed : copy.failed}:{' '}
                </span>
                {copy.check(check.name)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {other ? (
        <Button
          variant="ghost"
          size="sm"
          className="max-w-full justify-start px-0"
          onClick={() => onSelect(other.step.eventId)}
          aria-label={copy.inspect(other.index, other.label)}
        >
          <ArrowRight aria-hidden="true" />
          <span className="inline-flex min-w-0 items-center gap-x-1.5 truncate">
            {copy.eventNumber(other.index)}
            <MetaSeparator />
            <span className="truncate">{other.label}</span>
          </span>
        </Button>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 p-4">
      <h3 className="text-xs font-semibold">{title}</h3>
      {children}
    </section>
  );
}
function Field({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 text-xs leading-5">
      <dt className="flex items-start gap-1 text-muted-foreground">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
function ExactTime({ at }: { at: string }) {
  return (
    <time
      dateTime={at}
      title={dateTime.format(new Date(at))}
      className="break-all font-mono text-xs"
    >
      {at}
    </time>
  );
}
