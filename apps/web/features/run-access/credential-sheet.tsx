'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  testCredentialPutRequestSchema,
  type TestCredential,
  type TestCredentialPutRequest,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldError,
} from '@agentrail/ui/components/field';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@agentrail/ui/components/sheet';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@agentrail/ui/components/dialog';
import { useCredentialWrites } from '../../api/run-access/mutations';
import { errorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { credentialKindsForSurface, type CredentialSurface } from './surfaces';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { runAccessCopy as copy } from './copy';

export function CredentialSheet({
  open = true,
  surface,
  credential,
  onClose,
  onSaved,
  restoreFocus,
}: {
  open?: boolean;
  surface: CredentialSurface;
  credential: TestCredential | undefined;
  onClose: () => void;
  /** After a save the API confirmed, before the sheet closes. */
  onSaved?: (() => void) | undefined;
  restoreFocus: () => void;
}) {
  const write = useCredentialWrites();
  const [confirm, setConfirm] = useState(false);
  const kinds = credentialKindsForSurface(surface.kind);
  // A surface that takes either starts on the kind already saved, if any.
  const [chosen, setChosen] = useState<TestCredentialPutRequest['kind'] | null>(
    () =>
      kinds.find((option) => option === credential?.kind) ?? kinds[0] ?? null,
  );
  const kind = chosen;
  const locked = write.locked(surface.id);
  const uncertain = write.uncertain(surface.id);
  const formId = `credential-${surface.id}`;
  return (
    <Sheet
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <SheetHeader>
          <SheetTitle>{surface.name}</SheetTitle>
          <SheetDescription>
            {kind === null ? copy.unsupported : copy.formDescription}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-4">
          <CredentialContext surface={surface} kind={kind} />
          {kinds.length > 1 && kind !== null ? (
            <div className="flex flex-col gap-2">
              <span
                className="text-sm text-muted-foreground"
                id={`${formId}-kind`}
              >
                {copy.chooseKind}
              </span>
              <SegmentedControl
                aria-labelledby={`${formId}-kind`}
                value={kind}
                onValueChange={(next) => {
                  const picked = kinds.find((one) => one === next);
                  if (picked) setChosen(picked);
                }}
              >
                {kinds.map((one) => (
                  <SegmentedControlItem key={one} value={one} disabled={locked}>
                    {one === 'api_key' ? copy.apiKey : copy.login}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          ) : null}
          {surface.kind === 'mcp_server' && kind === 'login' ? (
            <p className="text-sm text-muted-foreground">
              {copy.mcpSignInHint}
            </p>
          ) : null}
          {credential && !kinds.some((option) => option === credential.kind) ? (
            <>
              {kind !== null ? (
                <Alert>
                  <AlertDescription>{copy.mismatched}</AlertDescription>
                </Alert>
              ) : null}
              <StoredCredentialMetadata credential={credential} />
            </>
          ) : null}
          {kind !== null ? (
            <CredentialForm
              key={kind}
              formId={formId}
              kind={kind}
              signInUrl={surface.address}
              credential={credential}
              locked={locked}
              save={(input) =>
                write.save(surface.id, input, () => {
                  onSaved?.();
                  onClose();
                })
              }
            />
          ) : null}
          {write.error ? (
            <Alert variant="error">
              <AlertDescription>{errorMessage(write.error)}</AlertDescription>
            </Alert>
          ) : null}
          {uncertain ? (
            <Alert>
              <AlertDescription>{copy.uncertain}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex gap-2">
            {kind !== null ? (
              <Button type="submit" form={formId} disabled={locked}>
                {write.pending ? copy.saving : copy.save}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={onClose}>
              {copy.cancel}
            </Button>
            {credential ? (
              <Button
                type="button"
                variant="danger"
                disabled={locked}
                onClick={() => setConfirm(true)}
              >
                {copy.remove}
              </Button>
            ) : null}
          </div>
        </div>
        <Dialog open={confirm} onOpenChange={setConfirm}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{copy.confirmRemove}</DialogTitle>
              <DialogDescription>{copy.confirmDescription}</DialogDescription>
            </DialogHeader>
            {write.error ? (
              <Alert variant="error">
                <AlertDescription>{errorMessage(write.error)}</AlertDescription>
              </Alert>
            ) : null}
            {uncertain ? (
              <Alert>
                <AlertDescription>{copy.uncertain}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirm(false)}>
                {copy.cancel}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={locked}
                onClick={() => write.remove(surface.id, onClose)}
              >
                {write.pending ? copy.removing : copy.remove}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}

function CredentialContext({
  surface,
  kind,
}: {
  surface: CredentialSurface;
  kind: TestCredentialPutRequest['kind'] | null;
}) {
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="flex items-center gap-1 text-muted-foreground">
          {copy.surface}
          <InfoTip label={aboutLabel(copy.surface)}>
            {tooltips.glossary.surface}
          </InfoTip>
        </dt>
        <dd className="min-w-0 break-all">{surface.host ?? copy.hostNotSet}</dd>
        {kind !== null ? (
          <>
            <dt className="text-muted-foreground">{copy.kind}</dt>
            <dd>{kind === 'api_key' ? copy.apiKey : copy.login}</dd>
          </>
        ) : null}
      </dl>
      {surface.host === null ? (
        <Alert>
          <AlertDescription>
            <p>{copy.missingHostHint}</p>
            <Link
              href={routes.brandVault}
              className="underline underline-offset-4"
            >
              {copy.reviewSurface}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function StoredCredentialMetadata({
  credential,
}: {
  credential: TestCredential;
}) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      <dt>{copy.kind}</dt>
      <dd>{credential.kind === 'api_key' ? copy.apiKey : copy.login}</dd>
      {credential.login !== null ? (
        <>
          <dt>{copy.loginLabel}</dt>
          <dd>{credential.login}</dd>
        </>
      ) : null}
      {credential.signInUrl !== null ? (
        <>
          <dt>{copy.signInUrl}</dt>
          <dd>{credential.signInUrl}</dd>
        </>
      ) : null}
    </dl>
  );
}

function CredentialForm({
  formId,
  kind,
  signInUrl,
  credential,
  locked,
  save,
}: {
  formId: string;
  kind: TestCredentialPutRequest['kind'];
  /** Where the surface's sign-in starts, when its vault says. */
  signInUrl: string | null;
  credential: TestCredential | undefined;
  locked: boolean;
  save: (input: TestCredentialPutRequest) => void;
}) {
  const form = useForm<TestCredentialPutRequest>({
    resolver: zodResolver(testCredentialPutRequestSchema),
    shouldUnregister: true,
    resetOptions: { keepDirtyValues: true },
    values:
      kind === 'login'
        ? {
            kind,
            login: credential?.kind === 'login' ? (credential.login ?? '') : '',
            signInUrl:
              credential?.kind === 'login'
                ? (credential.signInUrl ?? '')
                : (signInUrl ?? ''),
            secret: '',
          }
        : { kind, secret: '' },
  });
  const submit = form.handleSubmit((input) => {
    save(input);
    form.resetField('secret', { defaultValue: '' });
  });
  return (
    <form
      id={formId}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <input type="hidden" {...form.register('kind')} />
      <FieldGroup>
        {kind === 'login' ? (
          <>
            <Controller
              name="login"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="credential-login">
                    {copy.loginLabel}
                  </FieldLabel>
                  <Input
                    {...field}
                    id="credential-login"
                    autoComplete="off"
                    disabled={locked}
                    aria-invalid={fieldState.invalid}
                    aria-describedby={
                      fieldState.error ? 'credential-login-error' : undefined
                    }
                  />
                  <FieldError id="credential-login-error">
                    {fieldState.error?.message}
                  </FieldError>
                </Field>
              )}
            />
            <Controller
              name="signInUrl"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="credential-url">
                    {copy.signInUrl}
                  </FieldLabel>
                  <Input
                    {...field}
                    id="credential-url"
                    autoComplete="off"
                    disabled={locked}
                    aria-invalid={fieldState.invalid}
                    aria-describedby={
                      fieldState.error ? 'credential-url-error' : undefined
                    }
                  />
                  <FieldError id="credential-url-error">
                    {fieldState.error?.message}
                  </FieldError>
                </Field>
              )}
            />
          </>
        ) : null}
        <Controller
          name="secret"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="credential-secret">
                {kind === 'login' ? copy.password : copy.secret}
              </FieldLabel>
              <Input
                {...field}
                id="credential-secret"
                type="password"
                autoComplete="new-password"
                disabled={locked}
                aria-invalid={fieldState.invalid}
                aria-describedby={
                  fieldState.error ? 'credential-secret-error' : undefined
                }
              />
              <FieldError id="credential-secret-error">
                {fieldState.error?.message}
              </FieldError>
            </Field>
          )}
        />
      </FieldGroup>
    </form>
  );
}
