import type { SimulationAnalyticsReport } from '@agentrail/contracts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { analyticsScreenCopy as copy } from './screen-copy';
import { Section, SectionEmpty } from './section';

const NUMBER = 'text-right tabular-nums';
const n = (value: number) => value.toLocaleString('en-US');

/** For a workspace with no workflows: each topic's judged runs, and how often the agent mentioned and chose the product. */
export function TopicTable({
  topics,
}: {
  topics: SimulationAnalyticsReport['topicBreakdown'];
}) {
  const labels = copy.topics;
  const rows = topics.filter((topic) => topic.runs > 0);
  return (
    <Section title={labels.title} hint={labels.hint}>
      {rows.length === 0 ? (
        <SectionEmpty title={labels.empty} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="whitespace-nowrap">
              <TableHead>{labels.topic}</TableHead>
              <TableHead className="text-right">{labels.runs}</TableHead>
              <TableHead className="text-right">{labels.mentioned}</TableHead>
              <TableHead className="text-right">{labels.chosen}</TableHead>
              <TableHead className="text-right">{labels.rate}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((topic) => (
              <TableRow key={topic.topicId ?? topic.topicName}>
                <TableCell className="max-w-96 font-medium whitespace-normal">
                  {topic.topicName}
                </TableCell>
                <TableCell className={NUMBER}>{n(topic.runs)}</TableCell>
                <TableCell className={NUMBER}>{n(topic.mentioned)}</TableCell>
                <TableCell className={NUMBER}>{n(topic.chosen)}</TableCell>
                <TableCell className={NUMBER}>
                  {topic.rate === null ? (
                    <span className="text-muted-foreground">{copy.none}</span>
                  ) : (
                    <span className="font-semibold">
                      {copy.pct(topic.rate)}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
