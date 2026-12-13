'use client';
import type { BrandVaultCompetitorCreateRequest } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Field, FieldGroup, FieldLabel } from '@agentrail/ui/components/field';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import { Input } from '@agentrail/ui/components/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { useState } from 'react';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { vaultCopy as copy } from './copy';
import { entityName, type VaultEntity } from './model';

const WHOLE_COMPANY = '__company__';

export function AddCompetitorDialog({
  open,
  admin,
  products,
  pending,
  locked,
  error,
  onClose,
  restoreFocus,
  onSave,
}: {
  open: boolean;
  admin: boolean;
  products: readonly VaultEntity[];
  pending: boolean;
  locked: boolean;
  error: unknown;
  onClose: () => void;
  restoreFocus: () => void;
  onSave: (input: BrandVaultCompetitorCreateRequest) => void;
}) {
  const active = open && admin;
  return (
    <HoldOpen open={active}>
      {active ? (
        <CompetitorForm
          open={active}
          products={products}
          pending={pending}
          locked={locked}
          error={error}
          onClose={onClose}
          restoreFocus={restoreFocus}
          onSave={onSave}
        />
      ) : null}
    </HoldOpen>
  );
}

function CompetitorForm({
  open,
  products,
  pending,
  locked,
  error,
  onClose,
  restoreFocus,
  onSave,
}: {
  open: boolean;
  products: readonly VaultEntity[];
  pending: boolean;
  locked: boolean;
  error: unknown;
  onClose: () => void;
  restoreFocus: () => void;
  onSave: (input: BrandVaultCompetitorCreateRequest) => void;
}) {
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [targetId, setTargetId] = useState<string>(WHOLE_COMPANY);
  const trimmedName = name.trim();
  const trimmedDomain = domain.trim();
  const canSave = trimmedName.length > 0 && trimmedDomain.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!pending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.addCompetitor}</DialogTitle>
          <DialogDescription>{copy.addCompetitorDescription}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || locked || !canSave) return;
            onSave({
              name: trimmedName,
              domain: trimmedDomain,
              ...(targetId !== WHOLE_COMPANY
                ? { competesWithEntityId: targetId }
                : {}),
            });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="vault-competitor-name">
                {copy.competitorNameLabel}
              </FieldLabel>
              <Input
                id="vault-competitor-name"
                value={name}
                maxLength={200}
                placeholder={copy.competitorNamePlaceholder}
                disabled={pending || locked}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="vault-competitor-domain">
                {copy.domainLabel}
              </FieldLabel>
              <Input
                id="vault-competitor-domain"
                value={domain}
                placeholder={copy.competitorDomainPlaceholder}
                disabled={pending || locked}
                autoComplete="off"
                onChange={(event) => setDomain(event.target.value)}
              />
            </Field>
            {products.length > 1 ? (
              <Field>
                <FieldLabel htmlFor="vault-competitor-target">
                  {copy.competesWithLabel}
                </FieldLabel>
                <Select
                  value={targetId}
                  disabled={pending || locked}
                  onValueChange={setTargetId}
                >
                  <SelectTrigger id="vault-competitor-target">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value={WHOLE_COMPANY}>
                        {copy.wholeCompany}
                      </SelectItem>
                      {products.map((product) => (
                        <SelectItem key={product.id} value={product.id}>
                          {entityName(product)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </FieldGroup>
          {error ? (
            <RequestError
              error={error}
              message={writeErrorMessage(error, true)}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              {copy.cancel}
            </Button>
            <Button disabled={pending || locked || !canSave}>
              {pending ? copy.saving : copy.saveCompetitor}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
