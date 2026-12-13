// Synthetic golden vector, calculated independently with HMAC-SHA256.
export const HANDOFF_VECTOR = {
  hashKey: 'synthetic-workspace-key-for-handoff-tests',
  input: {
    traceparent: '00-11111111111111111111111111111111-2222222222222222-01',
    hashKeyId: '65043bd0bbc7b543',
    issuedAt: 1793743200000,
    method: 'POST',
    target: '/api/mcp?x=1+2&x=%20',
  },
  token:
    'ah1.65043bd0bbc7b543.1793743200000.00-11111111111111111111111111111111-2222222222222222-01.1928383719116ba2a719a91e8f53adcc305b165d0c12c79648587e86d0826aa8',
} as const;
