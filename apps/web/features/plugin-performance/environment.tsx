'use client';
import { pluginEnvironmentSchema } from '@agentrail/contracts';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { PerformanceChoice } from './choice';
import { performanceCopy as copy } from './copy';
export function usePerformanceEnvironment() {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const environment = pluginEnvironmentSchema
    .catch('production')
    .parse(params.get('environment'));
  return {
    environment,
    change: (value: string) => replace({ environment: value }),
  };
}
export function EnvironmentChoice({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <PerformanceChoice
      label={copy.fields.environment}
      value={value}
      onChange={onChange}
      choices={Object.entries(copy.environments).map(([value, label]) => ({
        value,
        label,
      }))}
    />
  );
}
