import { describe, expect, it } from 'vitest';
import { usageFacts } from './usage';

const counted = {
  tokensIn: '62345',
  tokensOut: '2104',
  cacheReadTokens: '40000',
  cacheWriteTokens: '1200',
  providerCalls: 7,
  cost: '0.306312',
};

describe('what an attempt spent, as its facts say it', () => {
  it('keeps a cost too small for four places from reading as nothing', () => {
    expect(usageFacts({ ...counted, cost: '0.0000123' }).cost).toBe(
      '$0.000012',
    );
    expect(usageFacts(counted).cost).toBe('$0.31');
  });

  it('never shows a cost the gateway could not price as nothing spent', () => {
    expect(usageFacts({ ...counted, cost: null }).cost).toBeNull();
  });
});
