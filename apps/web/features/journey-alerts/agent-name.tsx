import { alertsCopy as copy } from './copy';

/** An agent as the journey recorded it: name only when no model was recorded. */
export function AgentName({
  name,
  model,
}: {
  name: string | null;
  model: string | null;
}) {
  return (
    <>
      <span className="font-medium">{name ?? copy.unnamedAgent}</span>
      {model === null ? null : (
        <>
          {' '}
          <span className="font-mono text-xs text-muted-foreground">
            {model}
          </span>
        </>
      )}
    </>
  );
}
