import type {
  SdkSetupPlanView,
  SdkSetupServiceView,
} from '@agentrail/contracts';
import { sdkSetupCopy, serviceKindCopy } from './copy';

const copy = sdkSetupCopy.review;

// The API builds every step from the services it sends with them, so a step
// naming a service the plan does not hold is a broken answer, not a state.
export class SetupPlanServiceMissingError extends Error {
  override readonly name = 'SetupPlanServiceMissingError';
}

interface PlacedService {
  repository: string;
  service: SdkSetupServiceView;
}

// The plan names services by id in its contracts, order steps and deploy
// notes; the page names them by repository, folder and kind.
export function placeServices(plan: SdkSetupPlanView) {
  const placed = new Map<string, PlacedService>();
  for (const repository of plan.repositories)
    for (const service of repository.services)
      placed.set(service.id, { repository: repository.fullName, service });
  return (serviceId: string) => {
    const found = placed.get(serviceId);
    if (!found)
      throw new SetupPlanServiceMissingError(
        'The setup plan names a service it does not hold',
      );
    return found;
  };
}

// "apps/dashboard (Browser site)", or "(Server)" alone at the repository's root.
export function serviceInRepository(service: SdkSetupServiceView) {
  const kind = serviceKindCopy[service.kind];
  return service.appPath === '.' ? kind : `${service.appPath} (${kind})`;
}

export function serviceAcrossRepositories({
  repository,
  service,
}: PlacedService) {
  return service.appPath === '.'
    ? `${repository} (${serviceKindCopy[service.kind]})`
    : `${repository}/${service.appPath} (${serviceKindCopy[service.kind]})`;
}

export function orderStepSentences(plan: SdkSetupPlanView) {
  const place = placeServices(plan);
  return plan.orderSteps.map((step) =>
    copy.step(
      serviceAcrossRepositories(place(step.beforeServiceId)),
      serviceAcrossRepositories(place(step.afterServiceId)),
    ),
  );
}

export function deployNoteSentences(plan: SdkSetupPlanView) {
  const place = placeServices(plan);
  return plan.deployNotes.map((note) => {
    const before = place(note.beforeServiceId);
    return copy.deployNote(
      before.repository,
      serviceInRepository(before.service),
      serviceInRepository(place(note.afterServiceId).service),
    );
  });
}

// Hosts as the Admin types them: separated by commas or spaces, any case.
export function hostsFromText(text: string) {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((host) => host.toLowerCase())
        .filter((host) => host.length > 0),
    ),
  ];
}
