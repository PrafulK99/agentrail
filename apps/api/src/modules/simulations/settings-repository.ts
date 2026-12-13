import type {
  DatabaseExecutor,
  Selectable,
  SimulationSettings,
} from '@agentrail/db';

export type SimulationSettingsRow = Selectable<SimulationSettings>;

/** A workspace's saved settings; none until someone saves them. */
export function findSimulationSettings(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
): Promise<Pick<SimulationSettingsRow, 'samples' | 'cadence'> | undefined> {
  return executor
    .selectFrom('simulation_settings')
    .select(['samples', 'cadence'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .executeTakeFirst();
}

/** Writes a workspace's whole settings: the first save, or a change. */
export function upsertSimulationSettings(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    samples: number;
    cadence: SimulationSettingsRow['cadence'];
    now: Date;
  },
): Promise<Pick<SimulationSettingsRow, 'samples' | 'cadence'>> {
  return executor
    .insertInto('simulation_settings')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      samples: input.samples,
      cadence: input.cadence,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id']).doUpdateSet({
        samples: input.samples,
        cadence: input.cadence,
        updated_at: input.now,
      }),
    )
    .returning(['samples', 'cadence'])
    .executeTakeFirstOrThrow();
}
