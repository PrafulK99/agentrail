import { PrCheckFileScreen } from '../../../../features/pr-checks/check-file-screen';

// `repository` is one value; a repeated one names no repository.
function one(value: string | string[] | undefined) {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export default async function PrCheckFilePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { repository } = await searchParams;
  return <PrCheckFileScreen repository={one(repository)} />;
}
