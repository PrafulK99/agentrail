import { describe, expect, it } from 'vitest';

import { withShownMoney } from '../../src/modules/ask-agentrail/money-shown.js';

describe('money in what the chat reads', () => {
  // Fails if someone stops giving the model the written amount: it printed
  // run 0191e8a2-4ea3-7b4c-a934-edc49f0472c6's cost as "$0.4499976".
  it('puts each amount’s written form beside it, keeping the number', () => {
    expect(
      withShownMoney({
        run: { id: '0191e8a2-4ea3-7b4c-a934-edc49f0472c6' },
        attempts: [
          { attempt: 1, usage: { tokensIn: '28264', cost: '0.4499976' } },
          { attempt: 2, usage: { tokensIn: null, cost: null } },
        ],
        spend: { usd: '23.04', pricedRuns: 96 },
      }),
    ).toEqual({
      run: { id: '0191e8a2-4ea3-7b4c-a934-edc49f0472c6' },
      attempts: [
        {
          attempt: 1,
          usage: { tokensIn: '28264', cost: '0.4499976', costShown: '$0.45' },
        },
        { attempt: 2, usage: { tokensIn: null, cost: null } },
      ],
      spend: { usd: '23.04', usdShown: '$23.04', pricedRuns: 96 },
    });
  });
});
