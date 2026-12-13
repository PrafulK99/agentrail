#!/usr/bin/env bash
# The Cursor launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is Cursor's own: how it is
# pointed at the gateway, how it is started, and which of its files are the
# session.
#
# Cursor calls only its own service, so the control plane hands it
# CURSOR_API_ENDPOINT -- the gateway's address for this run -- and a run token
# as CURSOR_API_KEY. It trades that "key" for a session at the gateway, which
# answers with stand-ins and puts a real session on every call after
# (agentrail/apps/credential-gateway, provider-session.ts). No real credential for our
# Cursor account is ever in this container.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

collect_session() {
  mkdir -p /output/session

  # Under the workspace it ran in: the transcript, one JSON line per
  # message, and `agent-tools/`, where a tool output too long for the stream
  # is kept whole. The stream keeps about 6 KB of it and names the file, so
  # without this copy every large output in the record would be a stub.
  # Each project keeps its own name, as Cursor's links name it: two projects'
  # folders copied to one place would land one inside the other.
  local project kept name
  for project in "$HOME"/.cursor/projects/*/; do
    name=$(basename "$project")
    for kept in agent-transcripts agent-tools; do
      [[ -d $project$kept ]] || continue
      if ! mkdir -p "/output/session/projects/$name" 2>>"$COLLECTION_ERRORS" \
          || ! cp -R "$project$kept" "/output/session/projects/$name/$kept" \
            2>>"$COLLECTION_ERRORS"; then
        printf 'could not copy .cursor %s/%s\n' "$name" "$kept" >>"$COLLECTION_ERRORS"
      fi
    done
  done

  # The chat itself, as Cursor keeps it: its store and what it says about it.
  if [[ -d $HOME/.cursor/chats ]]; then
    if ! cp -R "$HOME/.cursor/chats" /output/session/chats \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy .cursor/chats' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

# Cursor writes what it traded -- the run token, and the gateway's stand-ins
# -- to its auth file in the home, which is the host's disk. The stand-ins are
# worth nothing; the run token works until its run's expiry, so it does not
# outlive the run. A container SIGKILLed after the stop grace never reaches
# this, which the token's own expiry covers.
discard_credential() {
  rm -f "$HOME/.config/cursor/auth.json"
}

require_environment CURSOR_API_KEY CURSOR_API_ENDPOINT
probe_gateway "${CURSOR_API_ENDPOINT}"

# HTTP/1 for the agent's own connection. Measured: over HTTP/2 that
# connection goes to a host of its own, not the endpoint, and stalls through
# a proxy; over HTTP/1 every call goes to the endpoint.
mkdir -p "$HOME/.cursor"
printf '%s\n' '{"network":{"useHttp1ForAgent":true}}' \
  >"$HOME/.cursor/cli-config.json"

# The run's own MCP servers go into the file Cursor reads them from, and
# `--approve-mcps` below has it load them without asking (runtime LLD 7.2).
add_mcp_servers "$HOME/.cursor/mcp.json"

record_version agent

model=$(cat /input/model)
refuse_if_stopped
say "starting cursor with model ${model}"

# Print mode, one process per turn: the driver adds each turn's prompt, and
# `--resume <session>` after the first (driver/adapter.ts). Not `acp`, which
# keeps one session live but never says what a turn used; print mode's
# result line does, and the driver sends it to the gateway. --force runs
# every command without asking, as no one is there to approve one; --trust
# trusts the workspace, which headless runs require.
run_agent cursor agent -p --output-format stream-json --model "${model}" \
  --force --trust --approve-mcps

collect_session
mark_session_collected
discard_credential
record_changes
exit_as_agent
