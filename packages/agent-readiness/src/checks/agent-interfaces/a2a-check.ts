import type { Observation } from '@agentrail/readiness-contracts';

import type { Check } from '../../domain/outcome.js';
import { document, metadata, object } from '../api-auth/metadata.js';
import { successful, unavailable } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  PASSED,
  judged,
  unanswered,
} from '../outcomes.js';

/**
 * What the method asks of an agent card: who you are (a name), what you can
 * do (skills) and how to reach you (a URL, or the interfaces of A2A 1.0).
 * The card's own version does not matter.
 */
function missingFrom(card: Observation): string[] {
  const value = document(card).value;
  if (!object(value)) return ['a JSON object'];
  return [
    ...(typeof value.name === 'string' && value.name ? [] : ['name']),
    ...(Array.isArray(value.skills) ? [] : ['skills']),
    ...(typeof value.url === 'string' ||
    (Array.isArray(value.supportedInterfaces) &&
      value.supportedInterfaces.length > 0)
      ? []
      : ['url or supportedInterfaces']),
  ];
}

export const a2aAgentCard: Check = ({ bundle }) => {
  const cards = bundle.observations.filter(
    (o) => metadata(o)?.operation === 'a2a.card',
  );
  const answered = cards.filter(
    (o) => o.state !== 'missing' && (o.response.status ?? 0) !== 404,
  );
  const complete = answered.find(
    (o) => o.state === 'complete' && successful(o) && !missingFrom(o).length,
  );
  if (complete) {
    const card = document(complete).value;
    return judged('a2a-agent-card', PASSED, 'a2a.valid', [complete], {
      details: {
        name: object(card) && typeof card.name === 'string' ? card.name : '',
      },
    });
  }
  const first = answered[0];
  if (!first) {
    const probe = cards[0];
    return judged(
      'a2a-agent-card',
      FAILED,
      'a2a.none',
      probe ? [probe] : [],
      probe ? {} : unanswered(bundle, '/.well-known/agent-card.json'),
    );
  }
  const cause = unavailable(first);
  if (cause)
    return judged(
      'a2a-agent-card',
      COULDNT_CHECK,
      'collection.unreadable',
      [first],
      {
        details: { cause },
      },
    );
  return judged('a2a-agent-card', FAILED, 'a2a.invalid', [first], {
    details: { reason: `missing ${missingFrom(first).join(', ')}` },
  });
};
