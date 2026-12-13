import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { withDatabaseTestFixture } from './support/database.js';

function dropCheckedOutClient(connectionString: string) {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ARGUS_CHECKED_OUT_URL: connectionString,
  };
  delete childEnv.FORCE_COLOR;
  delete childEnv.NO_COLOR;
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx/esm', 'test/support/checked-out-client-drop.ts'],
        {
          cwd: new URL('..', import.meta.url).pathname,
          env: childEnv,
        },
      );
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.stdout.on('data', (value: Buffer) => {
        stdout += value.toString();
      });
      child.stderr.on('data', (value: Buffer) => {
        stderr += value.toString();
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    },
  );
}

// Fails if a socket drop on a checked-out client is left unhandled: Node
// exits the process, so this child would not report that its query failed.
describe('a checked-out client whose socket drops', () => {
  it('fails the query and leaves the process running', async () => {
    await withDatabaseTestFixture(async ({ connectionString }) => {
      const result = await dropCheckedOutClient(connectionString);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toBe('query-failed\n');
      expect(result.stderr).not.toContain('uncaughtException');
    });
  }, 30_000);
});
