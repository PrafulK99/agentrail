import type { McpPreinstallProblem } from './assignment-building.js';
import type { RunNowRefusal } from './run-now-service.js';

/** How to run it anyway: the agent is left to find the server, as on a schedule. */
const RUN_FOUND =
  'Run it without preinstalling, and the agent has to find and add the server itself.';

/** Why the product's MCP servers cannot be preinstalled, in a person's words. */
function preinstallMessage(problem: McpPreinstallProblem): string {
  switch (problem.kind) {
    case 'no_server':
      return `The Brand Vault lists no MCP server for this scenario's product, so there is nothing to preinstall. Add the MCP server in the Brand Vault, or run the scenario without preinstalling.`;
    case 'oauth':
      return `The MCP server ${problem.name} signs in with OAuth, which cannot be preinstalled yet. ${RUN_FOUND}`;
    case 'no_transport':
      return `The Brand Vault has no transport for the MCP server ${problem.name}: no address and no command to start it. Add its transport in the Brand Vault, or run the scenario without preinstalling.`;
    case 'no_key':
      return `The MCP server ${problem.name} signs in with a key, and a run of this scenario is given none, so the server cannot be preinstalled. ${RUN_FOUND}`;
    case 'unknown_scheme':
      return `The MCP server ${problem.name} signs in with an auth scheme Agentrail cannot send, so it cannot be preinstalled. Set its auth scheme to Bearer or Basic in the Brand Vault, or run the scenario without preinstalling.`;
    case 'unusable':
      return `The Brand Vault's address, command or sign-in name for the MCP server ${problem.name} is not one an agent can use. Correct its transport or sign-in in the Brand Vault, or run the scenario without preinstalling.`;
    case 'unnamed':
      return `One of this product's MCP servers has an empty server name in the Brand Vault, so an agent cannot be given it. Give it a server name in the Brand Vault, or run the scenario without preinstalling.`;
    case 'same_name':
      return `Two of this product's MCP servers are named ${problem.name} in the Brand Vault, and an agent can be given only one server by a name. Give each its own server name in the Brand Vault, or run the scenario without preinstalling.`;
  }
}

/** A refusal in the words a person reads. */
export function refusalMessage(refusal: RunNowRefusal): string {
  switch (refusal.kind) {
    case 'not_found':
      return 'This scenario does not exist or you do not have access to it.';
    case 'not_ready':
      return "This scenario's workflow has no version to run, so it cannot run. It can run once the workflow has a new version.";
    case 'starter_not_prepared':
      return "This scenario's starting project is still being prepared. Try again once it is ready.";
    case 'held_out':
      return 'This scenario is held out of runs for the judging benchmark. Clear held out on the scenario to run it.';
    case 'agent_model_not_offered':
      return 'This scenario does not run on the agent model you named, or that agent model can no longer be launched. Choose one of the agent models it runs on.';
    case 'quota_exceeded': {
      const remaining = Math.max(0, refusal.limit - refusal.used);
      const reached =
        remaining > 0 && refusal.needed !== undefined
          ? `This batch needs ${refusal.needed} runs, but only ${remaining} of your organization's ${refusal.limit} monthly runs remain.`
          : `Your organization has reached its monthly limit of ${refusal.limit} runs.`;
      if (refusal.bookingUrl !== null)
        return `${reached} Book a call on the Usage page to increase your limit.`;
      const resetDate = refusal.resetsAt.slice(0, 10);
      return `${reached} Your monthly allowance resets on ${resetDate} (UTC).`;
    }
    case 'changed':
      return 'This scenario or its workflow changed while it was being started, so nothing ran. Ask again to see what it would start now.';
    case 'vault_not_ready':
      return 'Publish a Brand Vault version before running these scenarios.';
    case 'product_missing':
      return "The Brand Vault no longer holds this scenario's product, so it cannot run.";
    case 'mcp_not_preinstallable':
      return preinstallMessage(refusal.problem);
  }
}
