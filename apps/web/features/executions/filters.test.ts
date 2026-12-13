import { describe, expect, it } from 'vitest';
import { readExecutionFilters } from './filters';

// The URL is shared and edited by hand; what the list query would refuse is
// dropped rather than turning the whole page into an error.
describe('execution filters read from the URL', () => {
  it.each([
    {
      rule: 'an empty project is its own repository value',
      url: 'repository=none',
      expected: { repository: 'none' },
    },
    {
      rule: 'a repository that is not a URL is dropped',
      url: 'repository=main',
      expected: {},
    },
    {
      rule: 'a status is kept',
      url: 'status=timed_out',
      expected: { status: 'timed_out' },
    },
    {
      rule: 'an internal ending is not a status, and is dropped',
      url: 'status=agent_failed',
      expected: {},
    },
    {
      rule: 'askType and judgingStatus filters are kept when valid',
      url: 'askType=comparison&judgingStatus=judged',
      expected: { askType: 'comparison', judgingStatus: 'judged' },
    },
    {
      rule: 'unknown askType or judgingStatus values are dropped',
      url: 'askType=unknown&judgingStatus=bogus',
      expected: {},
    },
  ])('$rule', ({ url, expected }) => {
    expect(readExecutionFilters(new URLSearchParams(url))).toEqual(expected);
  });
});
