import type { z } from 'zod';
import { workflowCopy as copy } from './copy';

export type DefinitionError = { path: string; label: string; message: string };
export function definitionErrors(
  issues: readonly z.core.$ZodIssue[],
): DefinitionError[] {
  return issues.map((issue) => {
    const path = issue.path.map(String);
    const labels = path
      .filter((part) => part !== 'content')
      .map((part) =>
        /^\d+$/.test(part)
          ? String(Number(part) + 1)
          : (copy.validationLabels[part] ?? copy.diagnostics),
      );
    const field = path.at(-1);
    let message = issue.message;
    if (issue.code === 'too_small')
      message =
        field === 'title'
          ? copy.requiredName
          : field === 'cites'
            ? copy.chooseCitation
            : copy.requiredDefinitionField;
    if (field === 'confirms' && issue.code === 'custom')
      message = copy.chooseExistingStep;
    if (issue.code === 'custom' && path.includes('signals'))
      message = copy.signalOrder;
    return { path: path.join('.'), label: labels.join(' · '), message };
  });
}
export function definitionError(
  errors: readonly DefinitionError[],
  path: string,
) {
  return errors
    .filter((error) => error.path === path)
    .map((error) => error.message)
    .join(' ');
}
