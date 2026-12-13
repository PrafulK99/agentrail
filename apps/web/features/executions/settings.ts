import type {
  SimulationSettingsResponse,
  SimulationSettingsUpdateRequest,
} from '@agentrail/contracts';

/** Only the settings that differ from the ones the form started from. */
export function changedSettings(
  values: SimulationSettingsResponse,
  saved: SimulationSettingsResponse,
): SimulationSettingsUpdateRequest {
  return {
    ...(values.samples === saved.samples ? {} : { samples: values.samples }),
    ...(values.cadence === saved.cadence ? {} : { cadence: values.cadence }),
  };
}
