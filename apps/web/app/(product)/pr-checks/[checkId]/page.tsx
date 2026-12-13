import { PrCheckScreen } from '../../../../features/pr-checks/detail-screen';

export default async function PrCheckPage({
  params,
}: {
  params: Promise<{ checkId: string }>;
}) {
  const { checkId } = await params;
  return <PrCheckScreen checkId={checkId} />;
}
