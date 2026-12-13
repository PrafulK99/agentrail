import { ComparisonScreen } from '../../../../features/agent-readiness/comparison-screen';

// Each of `from` and `to` is one value; a repeated one is not a scan id.
function one(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : undefined;
}

export default async function AgentReadinessComparisonPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { from, to } = await searchParams;
  return <ComparisonScreen from={one(from)} to={one(to)} />;
}
