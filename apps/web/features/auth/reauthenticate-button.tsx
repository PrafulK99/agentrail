'use client';
import { useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { Button } from '@agentrail/ui/components/button';
import { reauthenticate } from '../../lib/auth/actions';
import { authCopy } from './copy';

export function useReauthenticate() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function start() {
    setPending(true);
    setFailed(false);
    try {
      const url = await reauthenticate();
      if (!url) {
        setPending(false);
        setFailed(true);
        return;
      }
      window.location.assign(url);
    } catch (error) {
      unstable_rethrow(error);
      // Any failure, a defect included, offers the button again; the browser's
      // own error reporting still sees it.
      setPending(false);
      setFailed(true);
      reportError(error);
    }
  }
  return { pending, failed, start };
}

export function ReauthenticateButton() {
  const { pending, failed, start } = useReauthenticate();
  return (
    <div className="flex flex-col gap-3">
      <Button
        size="sm"
        type="button"
        variant="primary"
        disabled={pending}
        onClick={() => void start()}
      >
        {pending ? authCopy.loading : authCopy.login.action}
      </Button>
      {failed ? (
        <p role="alert" className="text-[13px]">
          {authCopy.error.description}
        </p>
      ) : null}
    </div>
  );
}
