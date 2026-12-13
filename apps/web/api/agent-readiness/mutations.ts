'use client';

import { useMutation } from '@tanstack/react-query';
import type { AgentReadinessSettingsRequest } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { readinessKeys } from './keys';
import {
  createReadinessFixPrompt,
  downloadReadinessSkill,
  saveReadinessSettings,
  startReadinessScan,
} from './requests';

// Scan now returns the active scan rather than starting a second, so pressing
// it again after a lost answer is safe: the history is read again either way.
export function useScanNowMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    () => startReadinessScan(api, scope.workspaceId),
    [readinessKeys.lists(scope)],
  );
}

// Settings are sent whole, so a repeat saves the same thing. With readiness
// on, saving starts a scan, which the history then shows.
export function useSaveReadinessSettingsMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: AgentReadinessSettingsRequest) =>
      saveReadinessSettings(api, scope.workspaceId, input),
    [readinessKeys.settings(scope), readinessKeys.lists(scope)],
  );
}

// The fix prompt and the skill are made from what the scan recorded. Nothing
// is written, so nothing is invalidated.
export function useReadinessFixPrompt(scanId: string) {
  const { api, scope } = useWorkspaceScope();
  return useMutation({
    mutationFn: (findingIds: readonly string[]) =>
      createReadinessFixPrompt(api, scope.workspaceId, scanId, findingIds),
  });
}

export function useReadinessSkillDownload(scanId: string) {
  const { api, scope } = useWorkspaceScope();
  return useMutation({
    mutationFn: (findingIds: readonly string[]) =>
      downloadReadinessSkill(api, scope.workspaceId, scanId, findingIds),
  });
}
