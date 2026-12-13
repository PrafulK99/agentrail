import { secretValueErrors } from '../plugins/config.js';
import { readDeployedSecret } from './deployed-secret.js';

/**
 * `pnpm --filter @agentrail/api --silent check:deployed-secret < secret.json`
 *
 * Reads a deployed environment's API secret (the JSON object Secrets Manager
 * holds) on stdin and checks each value against its field in the API's
 * configuration schema. Prints one line per refused key, naming the key and
 * never the value, and exits 1 if there is any. The deploy runs it through
 * `scripts/deployment/check-api-secret.sh` before the API stack is applied.
 */

const secret = readDeployedSecret();
const errors = secretValueErrors(secret, process.argv.slice(2));
for (const error of errors) console.error(error.message);
if (errors.length > 0) {
  console.error(
    `${String(errors.length)} value(s) in the API secret would stop the API from starting.`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `No value in the API secret is refused (${String(Object.keys(secret).length)} keys checked).`,
  );
}
