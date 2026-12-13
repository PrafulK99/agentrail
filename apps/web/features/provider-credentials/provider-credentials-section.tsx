'use client';
import { useState } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import type { OrganizationByokProvider } from '@agentrail/contracts';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { toast } from '@agentrail/ui/components/sonner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import {
  useDeleteOrganizationProviderCredential,
  useOrganizationProviderCredentials,
  usePutOrganizationProviderCredential,
} from '../../api/provider-credentials';
import { errorMessage } from '../../lib/api-error-message';

const PROVIDERS: ReadonlyArray<{
  value: OrganizationByokProvider;
  label: string;
}> = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google Gemini' },
  { value: 'xai', label: 'xAI' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'meta', label: 'Meta' },
];

function providerLabel(value: OrganizationByokProvider): string {
  return PROVIDERS.find((item) => item.value === value)?.label ?? value;
}

export function ProviderCredentialsSection() {
  const query = useOrganizationProviderCredentials(true);
  const save = usePutOrganizationProviderCredential();
  const remove = useDeleteOrganizationProviderCredential();

  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<OrganizationByokProvider>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const items = query.data?.items ?? [];

  function openForProvider(
    initialProvider: OrganizationByokProvider = 'openai',
  ) {
    const existing = items.find((item) => item.provider === initialProvider);
    setProvider(initialProvider);
    setBaseUrl(initialProvider === 'cursor' ? '' : (existing?.baseUrl ?? ''));
    setApiKey('');
    setFormError(null);
    setOpen(true);
  }

  function handleProviderChange(nextProvider: OrganizationByokProvider) {
    const existing = items.find((item) => item.provider === nextProvider);
    setProvider(nextProvider);
    setBaseUrl(nextProvider === 'cursor' ? '' : (existing?.baseUrl ?? ''));
    setFormError(null);
  }

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (!apiKey.trim()) {
      setFormError('Enter your provider API key.');
      return;
    }
    const trimmedUrl = provider === 'cursor' ? '' : baseUrl.trim();
    save.mutate(
      {
        provider,
        body: {
          apiKey: apiKey.trim(),
          baseUrl: trimmedUrl.length > 0 ? trimmedUrl : null,
        },
      },
      {
        onSuccess: () => {
          setApiKey('');
          setOpen(false);
          toast.success(`Saved ${providerLabel(provider)} key.`);
        },
        onError: (err) => setFormError(errorMessage(err)),
      },
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs leading-5 text-muted-foreground">
          Use your own model provider keys for simulation runs across this
          organization. Runs using your own keys do not count toward your
          monthly execution limit. Unconfigured providers use Agentrail&apos;s
          keys.
        </p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="shrink-0"
          onClick={() => openForProvider('openai')}
        >
          <Plus aria-hidden="true" className="mr-1.5 size-4" />
          Add provider key
        </Button>
      </div>

      {query.error ? (
        <Alert variant="error">
          <AlertDescription>{errorMessage(query.error)}</AlertDescription>
        </Alert>
      ) : null}

      {items.length === 0 ? (
        <div className="flex items-center gap-3 rounded-lg border border-dashed px-4 py-4 text-sm text-muted-foreground">
          <KeyRound aria-hidden="true" className="size-4 shrink-0" />
          <span>
            No custom model provider keys configured. Simulation runs currently
            use Agentrail&apos;s keys.
          </span>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead>Endpoint</TableHead>
              <TableHead className="w-28 text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="font-medium">
                  {providerLabel(item.provider)}
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">
                  {item.baseUrl ?? 'Default'}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => openForProvider(item.provider)}
                    >
                      Replace
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove ${providerLabel(item.provider)} key`}
                      disabled={remove.isPending}
                      onClick={() => {
                        remove.mutate(item.provider, {
                          onSuccess: () =>
                            toast.success(
                              `Removed ${providerLabel(item.provider)} key.`,
                            ),
                          onError: (err) => toast.error(errorMessage(err)),
                        });
                      }}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Configure model provider key</DialogTitle>
            <DialogDescription>
              Stored securely and used for simulation runs on this provider.
              Saved keys cannot be read back.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="flex flex-col gap-4">
            {formError ? (
              <Alert variant="error">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}
            <FieldGroup className="gap-3">
              <Field>
                <FieldLabel htmlFor="byok-provider">Provider</FieldLabel>
                <Select
                  value={provider}
                  onValueChange={(value) =>
                    handleProviderChange(value as OrganizationByokProvider)
                  }
                >
                  <SelectTrigger id="byok-provider">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVIDERS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="byok-api-key">API key</FieldLabel>
                <Input
                  id="byok-api-key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="sk-..."
                />
              </Field>
              {provider !== 'cursor' ? (
                <Field>
                  <FieldLabel htmlFor="byok-base-url">
                    Base URL (optional)
                  </FieldLabel>
                  <Input
                    id="byok-base-url"
                    type="url"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder={
                      provider === 'openai'
                        ? 'https://resource.example.com/openai/v1'
                        : 'https://api.example.com/v1'
                    }
                  />
                  <FieldDescription>
                    Leave blank to use the default provider endpoint. Enter an
                    HTTPS URL for Azure OpenAI or a custom proxy.
                  </FieldDescription>
                </Field>
              ) : null}
            </FieldGroup>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save key'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
