'use client';
import { attributeValueSchemas } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { vaultCopy as copy } from './copy';
import { InspectButton, type Inspect } from './inspect-button';
import { EntityMenu, FactLinks, type FactActions } from './entity-block';
import { entityName, surfaceReach, type PlacedEntity } from './model';

/**
 * How an agent gets in: the sign-up pages, then each access path's steps in
 * their order and where the key is shown, every step with its own actions.
 */
export function AccessPaths({
  blocks,
  lines,
  actions,
  onInspect,
}: {
  blocks: readonly PlacedEntity[];
  lines: readonly PlacedEntity[];
  actions: FactActions;
  onInspect: Inspect;
}) {
  const signUps = blocks.filter(({ entity }) => entity.kind === 'sign_up');
  const paths = blocks.filter(({ entity }) => entity.kind !== 'sign_up');
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">{copy.signUpPages}</h2>
        {signUps.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-1/2">{copy.label('page')}</TableHead>
                {lines.length > 1 ? (
                  <TableHead>{copy.productLines}</TableHead>
                ) : null}
                <TableHead className="w-28">
                  <span className="sr-only">{copy.inspect}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {signUps.map((block) => {
                const name = entityName(block.entity);
                return (
                  <TableRow key={block.entity.id}>
                    <TableCell className="font-medium break-words">
                      {name}
                    </TableCell>
                    {lines.length > 1 ? (
                      <TableCell className="text-muted-foreground">
                        {surfaceReach(block, lines)}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <InspectButton
                        block={block}
                        label={name}
                        onInspect={onInspect}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">{copy.noSignUp}</p>
        )}
      </section>
      {paths.map((block) => (
        <AccessPath
          key={block.entity.id}
          block={block}
          actions={actions}
          onInspect={onInspect}
        />
      ))}
    </div>
  );
}

function AccessPath({
  block,
  actions,
  onInspect,
}: {
  block: PlacedEntity;
  actions: FactActions;
  onInspect: Inspect;
}) {
  const { entity } = block;
  // Each value is read through its contract: a stored value without its
  // order or text fails here, never shows as "step 0" with a blank line.
  const steps = entity.facts
    .filter((fact) => fact.attribute === 'access_step')
    .map((fact) => ({
      fact,
      step: attributeValueSchemas.access_step.parse(fact.value),
    }))
    .sort((a, b) => a.step.order - b.step.order);
  const keys = entity.facts
    .filter((fact) => fact.attribute === 'key_location')
    .map((fact) => ({
      fact,
      key: attributeValueSchemas.key_location.parse(fact.value),
    }));
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-medium">{copy.howAgentGetsKey}</h2>
        <div className="flex items-center gap-3">
          <EntityMenu entity={entity} actions={actions} />
          <InspectButton
            block={block}
            label={entityName(entity)}
            onInspect={onInspect}
          />
        </div>
      </div>
      <ol className="flex flex-col divide-y rounded-md border">
        {steps.map(({ fact, step }) => (
          <li key={fact.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border font-numeric text-xs tabular-nums">
              <span className="sr-only">{copy.step(step.order)}: </span>
              <span aria-hidden="true">{step.order}</span>
            </span>
            <span className="min-w-0 flex-1 text-sm break-words">
              {step.text}
            </span>
            {step.needs_person ? (
              <Badge variant="warning">{copy.needsPerson}</Badge>
            ) : null}
            <FactLinks fact={fact} label={step.text} actions={actions} />
          </li>
        ))}
      </ol>
      {keys.length > 0 ? (
        <>
          <h3 className="text-sm font-medium">{copy.whereKeyShown}</h3>
          <ul className="flex flex-col divide-y rounded-md border">
            {keys.map(({ fact, key }) => (
              <li key={fact.id} className="flex items-start gap-3 px-4 py-2.5">
                <span className="flex min-w-0 flex-1 flex-col text-sm">
                  <span className="break-words">{key.text}</span>
                  <span className="text-xs break-all text-muted-foreground">
                    {key.url}
                  </span>
                </span>
                <FactLinks fact={fact} label={key.text} actions={actions} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
