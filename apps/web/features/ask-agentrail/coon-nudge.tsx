'use client';

import { useId, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession } from '@agentrail/web-auth';
import { Sparkles, X } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { useNewJourneyAlertStops } from '../../api/journey-alerts/queries';
import { useSettingsOverview } from '../../api/settings-overview/queries';
import { contextCopy } from '../context/copy';
import { routes } from '../../lib/routes';
import { useOrganization } from '../../lib/organization-context';
import { useChat } from './chat-state';
import { askAgentrailCopy } from './copy';

const copy = askAgentrailCopy.nudge;
const notices = contextCopy.notices;

function nudgeSignals(alerts: number, silentSources: number) {
  const signals = [];
  if (alerts > 0) {
    signals.push({
      id: 'new-alerts',
      count: alerts,
      title: notices.newAlerts(alerts),
      detail: notices.newAlertsDetail,
      question: notices.newAlertsQuestion,
      label: copy.viewAlerts,
      href: routes.alerts,
    });
  }
  if (silentSources > 0) {
    signals.push({
      id: 'sources-silent',
      count: silentSources,
      title: notices.sourcesSilent(silentSources),
      detail: notices.sourcesSilentDetail,
      question: notices.sourcesSilentQuestion(silentSources),
      label: notices.finishSetup,
      href: routes.sources,
    });
  }
  return signals;
}

const dismissalEvent = 'coon-nudge-dismissed';

function subscribe(onChange: () => void) {
  window.addEventListener(dismissalEvent, onChange);
  return () => window.removeEventListener(dismissalEvent, onChange);
}

export function CoonNudge({ focusLauncher }: { focusLauncher: () => void }) {
  const pathname = usePathname();
  const { role, workspace } = useOrganization();
  const { user } = useSession();
  const titleId = useId();
  const chat = useChat();
  // Observe the shell's cached data without fetching on mount or focus.
  const alerts = useNewJourneyAlertStops(false);
  const overview = useSettingsOverview(false).data;
  const silentSources =
    role === 'admin' ? overview?.sources.awaitingFirstEvent : undefined;
  const signals = nudgeSignals(alerts ?? 0, silentSources ?? 0);
  const candidates = signals
    .filter(({ href }) => pathname !== href && !pathname.startsWith(`${href}/`))
    .map((signal) => ({
      signal,
      key: `coon-nudge:${workspace.id}:${signal.id}:${signal.count}`,
    }));
  const activeKey = useSyncExternalStore(
    subscribe,
    () =>
      candidates.find(({ key }) => sessionStorage.getItem(key) === null)?.key,
    () => undefined,
  );
  const active = candidates.find(({ key }) => key === activeKey);
  if (!active) return null;

  const { signal, key } = active;
  const needsFix = signal.id === 'new-alerts';
  const firstName = user?.firstName?.trim();
  function dismiss() {
    sessionStorage.setItem(key, '1');
    window.dispatchEvent(new Event(dismissalEvent));
  }

  return (
    <section
      aria-labelledby={titleId}
      className="fixed right-28 bottom-10 z-40 flex w-[304px] flex-col gap-1.5 rounded-md border border-[var(--color-border-menu)] bg-popover p-4 text-popover-foreground shadow-[var(--shadow-popover)]"
    >
      <div className="flex items-center justify-between gap-2">
        <p
          className={
            needsFix
              ? 'text-xs font-medium text-[var(--color-text-danger-strong)]'
              : 'text-xs font-medium text-[var(--tone-warning-ink)]'
          }
        >
          {copy.greeting(needsFix, firstName)}
        </p>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={copy.dismiss}
          onClick={() => {
            dismiss();
            focusLauncher();
          }}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <h2 id={titleId} className="text-sm font-semibold">
        {signal.title}
      </h2>
      <p className="text-xs leading-5 text-muted-foreground">{signal.detail}</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {chat.canAsk ? (
          <Button
            type="button"
            size="sm"
            disabled={chat.writing || chat.asking.isPending}
            onClick={() => {
              dismiss();
              chat.ask(signal.question, { newConversation: true, dock: true });
            }}
          >
            <Sparkles aria-hidden="true" />
            {needsFix ? copy.fix : copy.help}
          </Button>
        ) : null}
        <Button asChild size="sm" variant="outline">
          <Link href={signal.href}>{signal.label}</Link>
        </Button>
      </div>
    </section>
  );
}
