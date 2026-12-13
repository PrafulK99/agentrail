'use client';

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { CircleOff } from 'lucide-react';
import { useAgentAccess, useAgentSetup } from '../../api/agent-access/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { SettingsSection } from '../settings/settings-section';
import { Connections } from './connections';
import { agentsCopy as copy } from './copy';
import { SetupSections } from './setup-sections';

/**
 * Whether agents can act here at all. An Admin turns it off for everyone,
 * and connecting an agent then only leads to a refusal. A check that fails
 * again keeps the answer last loaded in view, as the setup does.
 */
function AgentAccessNotice() {
  const access = useAgentAccess();
  const retry = () => void access.refetch();
  if (hasBlockingQueryError(access)) {
    return (
      <div className="pb-6">
        <RequestError
          error={access.error}
          message={readFailure(access.error, copy.accessFailed)}
          retry={retry}
        />
      </div>
    );
  }
  const off = access.data?.enabled === false;
  if (!off && !access.isError) return null;
  return (
    <div className="flex flex-col gap-3 pb-6">
      {access.isError ? (
        <RequestError
          error={access.error}
          message={readFailure(access.error, copy.accessRefreshFailed)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {off ? (
        <Alert role="status">
          <CircleOff aria-hidden="true" />
          <AlertTitle>{copy.accessOff}</AlertTitle>
          <AlertDescription>{copy.accessOffHint}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/** Connect a coding agent to Agentrail, and see the ones acting for you. */
export function AgentsScreen() {
  const setup = useAgentSetup();
  return (
    <div className="flex flex-col">
      <AgentAccessNotice />
      {hasBlockingQueryError(setup) ? (
        <RequestError
          error={setup.error}
          message={readFailure(setup.error, copy.setupFailed)}
          retry={() => void setup.refetch()}
        />
      ) : setup.data ? (
        <>
          {setup.isError ? (
            <RequestError
              error={setup.error}
              message={readFailure(setup.error, copy.setupRefreshFailed)}
              presentation="refresh"
              retry={() => void setup.refetch()}
            />
          ) : null}
          <SetupSections setup={setup.data} />
        </>
      ) : (
        <PageLoading label={copy.setupLoading} presentation="form" />
      )}
      <SettingsSection title={copy.connections}>
        <Connections />
      </SettingsSection>
    </div>
  );
}
