import { Meter } from '@agentrail/ui/components/meter';
import { journeyCopy as copy } from './copy';
import { secondsLabel } from './format';
import type { JourneyReport } from './journey-report';
import { clock } from './journey-view';

const { percentages: words } = copy;

/** The three shares the Report opens with, each with the numbers behind it. */
export function JourneyPercentages({ report }: { report: JourneyReport }) {
  const { checksPassed, beforeFirstEdit, afterGoingBack } = report.percentages;
  const cards = [
    {
      key: 'checks',
      value: checksPassed.value,
      label: words.checksPassed,
      detail:
        checksPassed.checks === 0
          ? words.noChecks
          : words.checksDetail(checksPassed.passed, checksPassed.checks),
    },
    {
      key: 'edit',
      value: beforeFirstEdit.value,
      label: words.beforeFirstEdit,
      detail:
        beforeFirstEdit.at === null
          ? words.noEdit
          : words.firstEditAt(clock(beforeFirstEdit.at)),
    },
    {
      key: 'back',
      value: afterGoingBack.value,
      label: words.afterGoingBack,
      detail: words.returnsDetail(
        afterGoingBack.returns,
        secondsLabel(afterGoingBack.seconds),
      ),
    },
  ];
  return (
    <div className="grid grid-cols-3 gap-4">
      {cards.map((card) => (
        <Meter
          key={card.key}
          value={card.value}
          label={card.label}
          detail={card.detail}
          className="border bg-card px-6 py-5"
        />
      ))}
    </div>
  );
}
