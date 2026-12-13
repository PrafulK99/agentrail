'use client';
import { Button } from '@agentrail/ui/components/button';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Field, FieldGroup, FieldLabel } from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { useState } from 'react';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { vaultCopy as copy } from './copy';
import { entityName, type VaultEntity } from './model';

export function CompetitorDomainDialog({
  entity,
  admin,
  pending,
  locked,
  error,
  onClose,
  restoreFocus,
  onSave,
}: {
  entity: VaultEntity | undefined;
  admin: boolean;
  pending: boolean;
  locked: boolean;
  error: unknown;
  onClose: () => void;
  restoreFocus: () => void;
  onSave: (entityId: string, domain: string) => void;
}) {
  const kept = useKept(entity);
  const open = entity !== undefined && admin;
  return (
    <HoldOpen open={open}>
      {kept ? (
        <DomainEditor
          open={open}
          entity={kept}
          pending={pending}
          locked={locked}
          error={error}
          onClose={onClose}
          restoreFocus={restoreFocus}
          onSave={(domain) => onSave(kept.id, domain)}
        />
      ) : null}
    </HoldOpen>
  );
}

function DomainEditor({
  open,
  entity,
  pending,
  locked,
  error,
  onClose,
  restoreFocus,
  onSave,
}: {
  open: boolean;
  entity: VaultEntity;
  pending: boolean;
  locked: boolean;
  error: unknown;
  onClose: () => void;
  restoreFocus: () => void;
  onSave: (domain: string) => void;
}) {
  const [domain, setDomain] = useState(entity.domain ?? '');
  const [forEntity, setForEntity] = useState(entity.id);
  if (entity.id !== forEntity) {
    setForEntity(entity.id);
    setDomain(entity.domain ?? '');
  }
  const website = domain.trim();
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
          <DialogTitle>
            {copy.editDomain}: {entityName(entity)}
          </DialogTitle>
          <DialogDescription>{copy.domainDescription}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (website.length > 0) onSave(website);
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="vault-domain">{copy.domainLabel}</FieldLabel>
              <Input
                id="vault-domain"
                value={domain}
                disabled={pending}
                autoComplete="off"
                onChange={(event) => setDomain(event.target.value)}
              />
            </Field>
          </FieldGroup>
          {error ? (
            <RequestError error={error} message={writeErrorMessage(error)} />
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
            <Button disabled={pending || locked || website.length === 0}>
              {pending ? copy.saving : copy.saveDomain}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
