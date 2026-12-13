import type { PersonaForwarder } from '../../src/persona/persona-forwarder.js';

/** For a gateway whose test sends no persona question: any forward is a bug. */
export const noPersonaForwarder: PersonaForwarder = {
  forward: () =>
    Promise.reject(new Error('this test sends no persona question')),
};
