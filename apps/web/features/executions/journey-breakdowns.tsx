import { BarList } from '@agentrail/ui/components/bar-list';
import { journeyCopy as copy } from './copy';
import type { JourneyReport } from './journey-report';
import { stageColour } from './journey-style';

const { breakdowns: words } = copy;

const percent = (value: number | null) => `${String(value ?? 0)}%`;

/**
 * Where the time went by stage, how the agent found the pages it opened, and
 * whose sites they were on. A stage with no time says why.
 */
export function JourneyBreakdowns({ report }: { report: JourneyReport }) {
  return (
    <section className="grid gap-8 border bg-card p-4 xl:grid-cols-2">
      <div className="flex flex-col gap-3">
        <Heading>{words.time}</Heading>
        <ul className="flex flex-col gap-2">
          {report.breakdowns.time.map((part) => (
            <li
              key={part.stage}
              className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3rem] items-center gap-3 font-mono text-xs"
            >
              <span className="truncate">{copy.stages[part.stage]}</span>
              {part.state === 'reached' ? (
                <>
                  <span className="block h-1 bg-muted">
                    <span
                      className="block h-full"
                      style={{
                        width: percent(part.share.value),
                        background: stageColour(part.stage),
                      }}
                    />
                  </span>
                  <span className="text-right tabular-nums">
                    {percent(part.share.value)}
                  </span>
                </>
              ) : (
                <span className="col-span-2 text-muted-foreground">
                  {copy.notReached}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-3">
        <Heading>{words.found}</Heading>
        {report.breakdowns.pages === 0 ? (
          <p className="text-xs text-muted-foreground">{words.noPages}</p>
        ) : (
          <>
            <BarList
              emptyText={words.noPages}
              max={100}
              items={report.breakdowns.found.map(({ source, share }) => ({
                key: source,
                label: copy.found[source],
                value: share.value ?? 0,
                display: percent(share.value),
              }))}
            />
            <Heading>{words.sites}</Heading>
            <BarList
              emptyText={words.noPages}
              max={100}
              items={report.breakdowns.sites.map(({ site, share }) => ({
                key: site,
                label: words.siteKinds[site],
                value: share.value ?? 0,
                display: percent(share.value),
              }))}
            />
          </>
        )}
      </div>
    </section>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <h3 className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground uppercase">
      {children}
    </h3>
  );
}
