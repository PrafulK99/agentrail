import {
  scenarioListQuerySchema,
  scenarioWriteRequestSchema,
  scenarioUpdateRequestSchema,
} from '@agentrail/contracts';
import { adminOf, bodyOf } from './write-handlers.js';
import {
  field,
  required,
  result,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';
const DEFAULT_LIMIT = 50;
export function createScenarioToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);
  return {
    async simulations_list_scenarios(context, input) {
      const query = scenarioListQuerySchema.parse({
        limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
        cursor: field(input, 'cursor'),
        q: field(input, 'q'),
        unassigned: field(input, 'unassigned') === true ? 'true' : undefined,
        workflowId: field(input, 'workflowId'),
        surface: field(input, 'surface'),
        status: field(input, 'status'),
      });
      return result(
        'Scenarios in this workspace.',
        await services.scenarios.list(
          context,
          await workspaceOf(context, input),
          query,
        ),
        true,
      );
    },
    async simulations_get_scenario(context, input) {
      if (field(input, 'view') === 'versions') {
        const cursor = field<string>(input, 'cursor');
        return result(
          'A page of saved scenario versions.',
          await services.scenarios.versions(
            context,
            await workspaceOf(context, input),
            required(input, 'scenarioId'),
            {
              limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
              ...(cursor === undefined ? {} : { cursor }),
            },
          ),
          true,
        );
      }
      return result(
        'The scenario and its current text.',
        await services.scenarios.get(
          context,
          await workspaceOf(context, input),
          required(input, 'scenarioId'),
        ),
        true,
      );
    },
    async simulations_get_scenario_options(context, input) {
      return result(
        'Choices for scenario setup.',
        await services.scenarios.options(
          context,
          await workspaceOf(context, input),
        ),
        true,
      );
    },
    async simulations_create_scenario(context, input) {
      return result(
        'Created the scenario.',
        await services.scenarios.create(
          adminOf(context),
          await workspaceOf(context, input),
          bodyOf(scenarioWriteRequestSchema, input),
        ),
        true,
      );
    },
    async simulations_update_scenario(context, input) {
      return result(
        'Saved the scenario.',
        await services.scenarios.update(
          adminOf(context),
          await workspaceOf(context, input),
          required(input, 'scenarioId'),
          bodyOf(scenarioUpdateRequestSchema, input),
        ),
        true,
      );
    },
  };
}
