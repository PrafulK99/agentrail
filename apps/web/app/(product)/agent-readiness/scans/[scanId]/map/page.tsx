import { ResourceMapScreen } from '../../../../../../features/agent-readiness/resource-map-screen';

export default async function AgentReadinessResourceMapPage({
  params,
}: {
  params: Promise<{ scanId: string }>;
}) {
  const { scanId } = await params;
  return <ResourceMapScreen scanId={scanId} />;
}
