#!/usr/bin/env bash
# The do-nothing agent (runtime LLD 13.2). It calls no model and runs no
# program: it says what it is, leaves an empty session marked collected, and
# exits 0, so the record holds only what the run's setup and state reads did.
# The control plane hands it no variable (`none` in provider-credentials.ts).
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

printf '%s\n' 'do-nothing' >"$VERSION"
refuse_if_stopped
mkdir -p /output/session
mark_session_collected
say 'the do-nothing agent did nothing'
exit 0
