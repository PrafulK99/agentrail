import {
  GET_STARTED_STEPS,
  type GetStartedChecklist,
  type GetStartedStep,
} from '@agentrail/contracts';

const done = new Set<GetStartedStep['id']>([
  'research',
  'browser_script',
  'servers',
  'readiness_scan',
]);
const excluded: Partial<
  Record<GetStartedStep['id'], GetStartedStep['reason']>
> = {
  own_agent: 'agent_access_off',
  sign_in: 'no_sign_in_surface',
};

export function gettingStarted(): GetStartedChecklist {
  return {
    closed: false,
    steps: GET_STARTED_STEPS.map((id): GetStartedStep => {
      const reason = excluded[id];
      if (reason) return { id, applies: 'no', state: 'to_do', reason };
      if (id === 'github')
        return {
          id,
          applies: 'yes',
          state: 'attention',
          reason: 'github_paused',
        };
      return {
        id,
        applies: 'yes',
        state: done.has(id) ? 'done' : 'to_do',
        reason: null,
      };
    }),
  };
}
