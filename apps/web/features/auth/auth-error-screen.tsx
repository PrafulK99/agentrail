'use client';

import { ArrowRight } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { AuthAlert, AuthHeading } from './auth-fields';
import { authCopy } from './copy';
import { useReauthenticate } from './reauthenticate-button';

export function AuthErrorScreen() {
  const { pending, failed, start } = useReauthenticate();
  return (
    <div className="flex flex-col gap-8">
      <AuthHeading
        title={authCopy.error.title}
        description={authCopy.error.description}
      />
      <div className="flex flex-col gap-5">
        <Button
          type="button"
          size="xl"
          disabled={pending}
          onClick={() => void start()}
          className={`w-full font-[family-name:var(--font-chakra-petch)] text-[13px] font-medium tracking-[1.04px] ${pending ? '' : 'uppercase'}`}
        >
          {pending ? (
            authCopy.loading
          ) : (
            <>
              {authCopy.login.action}
              <ArrowRight aria-hidden="true" />
            </>
          )}
        </Button>
        {failed ? <AuthAlert>{authCopy.error.description}</AuthAlert> : null}
      </div>
    </div>
  );
}
