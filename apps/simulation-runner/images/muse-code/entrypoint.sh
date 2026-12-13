#!/usr/bin/env bash
# The Muse Code launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is Muse's own: how it is pointed
# at the gateway, how it is started, and which of its files are the session.
#
# The control plane hands it META_API_KEY -- a run token, never a Meta key --
# and META_BASE_URL, the gateway's address for this run. Muse needs no login
# step: an API key in the environment outranks any stored sign-in, and
# measured, with the bearer pin below `muse serve` sends it as
# `Authorization: Bearer` on every call with nothing written to its home.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# Muse's data home: the session logs, its index, plugin and skill caches.
# Measured: `initialize` reports it as $HOME/.local/share/muse.
MUSE_HOME="$HOME/.local/share/muse"

collect_session() {
  mkdir -p /output/session

  # `sessions/` is Muse's own record: per session a dated folder with
  # `session.jsonl`, the durable event log every view folds from, and the
  # host's view journals beside it. Deliberately NOT the whole data home:
  # the plugin and skill caches are megabytes of bundled files that have
  # nothing to do with the run.
  if [[ -d $MUSE_HOME/sessions ]]; then
    if ! cp -R "$MUSE_HOME/sessions" /output/session/sessions \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy muse sessions' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

# `set -u` would abort at the first expansion of a missing variable with
# nothing in never-started, so the check comes first.
require_environment META_API_KEY META_BASE_URL
# The run's own base URL, less the `/v1` the provider's clients append to.
probe_gateway "${META_BASE_URL%/v1}"

record_version muse

# The run's MCP servers go to Muse on the wire, in `session/start`'s
# `config.mcpServers`, which the driver's adapter reads from this file:
# nothing is written into Muse's configuration under the home, which is the
# host's disk (runtime LLD 7.2).
if prepare_mcp_servers /tmp/argus-run-mcp.json; then
  export AGENTRAIL_MCP_SERVERS=/tmp/argus-run-mcp.json
fi

model=$(cat /input/model)
refuse_if_stopped
say "starting muse with model ${model}"

# `serve` is Muse over the Muse Session Protocol on its stdio, which keeps
# one session live across turns so a question can be answered inside it (the
# driver's adapter, driver/adapter.ts). Approval mode is chosen on the wire
# there; `serve` has no flag for it.
#
# `endpoint_transport.base_url` is what points Muse at the gateway: Muse reads
# no base-URL variable (measured: its binary names none, and with only
# META_API_KEY set it calls api.meta.ai). It is a `-c` value rather than a
# line in ~/.config/muse/settings.json for the same reason as Codex's flag:
# argv inside a container the agent is already inside, where the file would
# leave the run token on the host's disk. The URL is given literally: `-c`
# expands a whole-value `${VAR}` only for secrets, its help says, and
# measured, a base URL given as `"${META_BASE_URL}"` is read as a relative URL.
# `endpoint_transport.auth = "bearer"` is the pin Muse's own stderr names for
# a base URL off api.meta.ai: without it Muse sends no key at all and prints
# "Meta bearer withheld" (measured against a stand-in; the gateway answered
# anyway, as the token is in the URL). With it the run token goes as the
# bearer, which the gateway removes and replaces with Meta's key.
#
# `--disable-sandbox`: the container is the isolation, and Muse's own sandbox
# inside it would deny the agent the installs and builds a real user's agent
# performs. `--trust-workspace` loads the project's own instructions, skills
# and rules, as a developer working in their own repository has them.
# `--model` pins the model for the host as well as the session: measured,
# when the model catalogue cannot be fetched Muse falls back to no default.
run_agent muse-code muse serve \
  --model "${model}" \
  --disable-sandbox \
  --trust-workspace \
  -c "endpoint_transport.base_url=$(jq --null-input --arg url "${META_BASE_URL}" '$url')" \
  -c 'endpoint_transport.auth="bearer"'

collect_session
mark_session_collected
record_changes
exit_as_agent
