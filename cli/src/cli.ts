#!/usr/bin/env node
// `agentrail check` loads only the check: never the session, telemetry or
// update-check code the signed-in commands load, so it contacts nothing but
// the site it scans. Every other command loads the full program.
const argv = process.argv.slice(2);

/** Node leaves `isTTY` undefined, not false, on a stream that is no terminal. */
const terminal = (stream: { readonly isTTY?: boolean }): boolean =>
  stream.isTTY ?? false;

if (argv[0] === 'check') {
  const { runCheck } = await import('./commands/check.js');
  process.exitCode = await runCheck(
    {
      env: process.env,
      stdout: {
        write: (text) => process.stdout.write(text),
        isTTY: terminal(process.stdout),
      },
      stderr: {
        write: (text) => process.stderr.write(text),
        isTTY: terminal(process.stderr),
      },
    },
    argv.slice(1),
  );
} else {
  const [{ run }, { processRuntime }] = await Promise.all([
    import('./program.js'),
    import('./runtime.js'),
  ]);
  process.exitCode = await run(processRuntime(), argv);
}
