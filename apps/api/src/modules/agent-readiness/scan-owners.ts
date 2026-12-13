import { publicScanLifecycle } from './public-scan-repository.js';
import type { ScanLifecycleRepository, ScanRef } from './scan-lifecycle.js';
import { workspaceScanLifecycle } from './scan-repository.js';

/** Runs `act` on the repository for the scan's owner, the scan narrowed to it. */
export function onScanLifecycle<T>(
  ref: ScanRef,
  act: <Ref extends ScanRef>(
    lifecycle: ScanLifecycleRepository<Ref>,
    ref: Ref,
  ) => T,
): T {
  return ref.owner === 'workspace'
    ? act(workspaceScanLifecycle, ref)
    : act(publicScanLifecycle, ref);
}
