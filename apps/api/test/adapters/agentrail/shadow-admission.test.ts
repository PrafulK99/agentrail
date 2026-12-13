import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import { expect, it } from 'vitest';

import { limitJourneyShadow } from '../../../src/adapters/agentrail/shadow-admission.js';

function arrival() {
  const request = new IncomingMessage(new Socket());
  return { request, response: new ServerResponse(request) };
}

// Fails if someone admits a request while another is in flight or before the
// interval has passed, frees the place only when a response finishes (a
// client that leaves keeps it for good), or lets an earlier request's
// response free a later one's place.
it('admits one request at a time, spaced, until its response closes however it ends', () => {
  let now = 0;
  const shadow = limitJourneyShadow(1_000, () => now);
  const admitted = (at: number) => {
    now = at;
    const { request, response } = arrival();
    const taken = shadow.admit(request);
    shadow.answering(request, response);
    return taken ? response : undefined;
  };

  const first = admitted(0);
  expect(first).toBeDefined();
  expect(admitted(2_000)).toBeUndefined();
  // The client left: the response closes without finishing.
  first?.emit('close');
  const second = admitted(2_000);
  expect(second).toBeDefined();
  first?.emit('close');
  expect(admitted(4_000)).toBeUndefined();
  second?.emit('close');
  admitted(4_000)?.emit('close');
  expect(admitted(4_999)).toBeUndefined();
  expect(admitted(5_000)).toBeDefined();
  expect(shadow.counts()).toEqual({ admitted: 4, busy: 2, interval: 1 });
});
