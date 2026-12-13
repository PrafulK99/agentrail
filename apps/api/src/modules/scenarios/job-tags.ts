import type { WorkflowContent } from '@agentrail/contracts';

import type { WORKSPACE_TAG_VOCABULARY } from '../tags/index.js';

type SeededSlug = (typeof WORKSPACE_TAG_VOCABULARY)[number]['slug'];

/**
 * The seeded tag a choice ask (no workflow) gets when generation writes it:
 * it asks which product to use, so Intent: Research.
 */
export const CHOICE_TAG_SLUGS: readonly SeededSlug[] = ['intent_research'];

/**
 * The seeded tags a job ask (an ask with a workflow) gets when generation
 * writes it: Intent: Implement, and the one Stage its workflow's steps are
 * mostly about. Read from the steps' matches, so no model decides it.
 *
 * A step installs the product when one of its alternatives is a package
 * install. More than half the steps installing makes the job Installation;
 * anything else (requests, commands, MCP calls, browser actions, repository
 * files) is the product wired into an app, Integration. Troubleshooting is
 * never picked: a workflow is drafted from a job the product does, and its
 * steps never encode an error being fixed.
 */
export function jobTagSlugs(content: WorkflowContent): readonly SeededSlug[] {
  const installing = content.steps.filter((step) =>
    step.alternatives.some(
      (alternative) => alternative.match.kind === 'package_install',
    ),
  ).length;
  return [
    'intent_implement',
    installing * 2 > content.steps.length
      ? 'stage_installation'
      : 'stage_integration',
  ];
}
