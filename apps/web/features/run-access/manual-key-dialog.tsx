'use client';
import { useState } from 'react';
import type { ManualTestCredential } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useCreateManualTestCredential,
  useUpdateManualTestCredential,
} from '../../api/run-access/manual-credentials';
import { errorMessage } from '../../lib/api-error-message';

export function ManualKeyDialog({
  open,
  credential,
  onClose,
}: {
  open: boolean;
  credential: ManualTestCredential | undefined;
  onClose: () => void;
}) {
  const create = useCreateManualTestCredential();
  const update = useUpdateManualTestCredential();

  const [name, setName] = useState(credential?.name ?? '');
  const [envVar, setEnvVar] = useState(credential?.envVar ?? '');
  const [hostsText, setHostsText] = useState(
    credential?.targetHosts.join(', ') ?? '',
  );
  const [secret, setSecret] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const isEditing = credential !== undefined;
  const pending = create.isPending || update.isPending;

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    const trimmedName = name.trim();
    const trimmedEnvVar = envVar.trim();
    const targetHosts = hostsText
      .split(/[\s,]+/)
      .map((host) => host.trim())
      .filter((host) => host.length > 0);
    const trimmedSecret = secret.trim();

    if (!trimmedName) {
      setFormError('Enter a name for this key.');
      return;
    }
    if (!trimmedEnvVar) {
      setFormError('Enter an environment variable name.');
      return;
    }
    if (!isEditing && !trimmedSecret) {
      setFormError('Enter the API key.');
      return;
    }

    if (isEditing) {
      update.mutate(
        {
          credentialId: credential.id,
          body: {
            name: trimmedName,
            envVar: trimmedEnvVar,
            targetHosts,
            ...(trimmedSecret.length > 0 ? { secret: trimmedSecret } : {}),
          },
        },
        {
          onSuccess: () => {
            setSecret('');
            onClose();
            toast.success(`Updated ${trimmedName}.`);
          },
          onError: (err) => setFormError(errorMessage(err)),
        },
      );
      return;
    }

    create.mutate(
      {
        name: trimmedName,
        envVar: trimmedEnvVar,
        targetHosts,
        secret: trimmedSecret,
      },
      {
        onSuccess: () => {
          setSecret('');
          onClose();
          toast.success(`Saved ${trimmedName}.`);
        },
        onError: (err) => setFormError(errorMessage(err)),
      },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? 'Edit API key' : 'Add API key'}
          </DialogTitle>
          <DialogDescription>
            Stored securely and provided to agents during runs. Saved keys
            cannot be read back.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {formError ? (
            <Alert variant="error">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor="manual-key-name">Name</FieldLabel>
              <Input
                id="manual-key-name"
                value={name}
                disabled={pending}
                onChange={(event) => setName(event.target.value)}
                placeholder="Stripe sandbox key"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="manual-key-env-var">
                Environment variable
              </FieldLabel>
              <Input
                id="manual-key-env-var"
                value={envVar}
                disabled={pending}
                onChange={(event) =>
                  setEnvVar(event.target.value.toUpperCase())
                }
                placeholder="STRIPE_API_KEY"
                className="font-mono"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="manual-key-domains">
                API domains (optional)
              </FieldLabel>
              <Input
                id="manual-key-domains"
                value={hostsText}
                disabled={pending}
                onChange={(event) => setHostsText(event.target.value)}
                placeholder="api.stripe.com"
                className="font-mono"
              />
              <FieldDescription>
                Comma-separated domains where this key is sent. Leave blank if
                the agent needs the raw value in its environment.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="manual-key-secret">API key</FieldLabel>
              <Input
                id="manual-key-secret"
                type="password"
                autoComplete="off"
                value={secret}
                disabled={pending}
                onChange={(event) => setSecret(event.target.value)}
                placeholder={
                  isEditing ? 'Leave blank to keep current key' : 'sk_test_...'
                }
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save key'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
