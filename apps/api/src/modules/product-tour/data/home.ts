import type {
  ConversationListResponse,
  OnboardingResponse,
} from '@agentrail/contracts';
import { sampleId } from './company.js';

export function onboarding(): OnboardingResponse {
  return { step: 'done', failed: false, readyNotice: false };
}

export function conversations(): ConversationListResponse {
  return {
    items: [
      {
        id: sampleId(101),
        title: 'Where do agents get stuck connecting a repository?',
      },
    ],
    nextCursor: null,
    availability: {
      available: false,
      reason: 'Ask Coon is unavailable during the product tour.',
    },
  };
}
