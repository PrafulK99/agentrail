import { describe, expect, it } from 'vitest';
import { executionDetailCopy, settingsRunCount } from './copy';
import { changedSettings } from './settings';

// A field nobody changed is never sent, so a save cannot put back a value
// another Admin changed meanwhile.
describe('the run settings a save sends', () => {
  it('sends only what changed', () => {
    expect(
      changedSettings(
        { samples: 3, cadence: 'weekly' },
        { samples: 3, cadence: 'daily' },
      ),
    ).toEqual({ cadence: 'weekly' });
  });
});

// Fails if singular counts regress to plural grammar ("1 scenarios", "1 agents",
// "1 runs", or "1 lines").
describe('singular grammar in execution copy', () => {
  it('uses singular nouns for 1 scenario, 1 agent, 1 run, and 1 line', () => {
    expect(settingsRunCount(1, 1, 1, 'daily')).toBe(
      '1 scenario, 1 agent, 1 run = 1 run a day',
    );
    expect(settingsRunCount(2, 3, 1, 'weekly')).toBe(
      '2 scenarios, 3 agents, 1 run = 6 runs a week',
    );
    expect(executionDetailCopy.openHints.moreLines(1)).toBe('… +1 line');
    expect(executionDetailCopy.openHints.moreLines(4)).toBe('… +4 lines');
  });
});
