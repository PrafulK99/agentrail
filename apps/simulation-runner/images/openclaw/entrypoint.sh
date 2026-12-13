#!/usr/bin/env bash
# The OpenClaw launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is OpenClaw's own: which provider
# it was handed, how it is told the gateway's address, the OpenClaw gateway it
# needs running beside it, how it is started, and which of its files are the
# session.
#
# One OpenClaw image serves six providers -- Anthropic, OpenAI, Google, xAI,
# DeepSeek and Meta -- each as a custom provider in OpenClaw's configuration.
# The control plane hands it one provider's variables, by the provider of the
# model the run froze.
#
# OpenClaw is two processes. Its gateway -- OpenClaw's own daemon, not to be
# confused with our credential gateway -- runs the agent, holds its sessions
# and calls the model; `openclaw acp` is a client of it that speaks the Agent
# Client Protocol on its stdio, which is what the driver keeps live. This
# script starts the first in the background, on loopback only, and the driver
# starts the second.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# OpenClaw's state and configuration, in the container and not under the
# home, which is the host's disk. Measured on 2026.11.3: every turn stores a
# snapshot of the configuration in the agent's database, base URL included,
# and the base URL holds the run token. Inside the container it goes when the
# container does; what of it reaches the record goes through `markSecrets`,
# as Codex's session files do.
OPENCLAW=/tmp/argus-openclaw
export OPENCLAW_STATE_DIR="$OPENCLAW/state"
export OPENCLAW_CONFIG_PATH="$OPENCLAW/openclaw.json"
# The gateway's own stdout and stderr: its narration, never the agent's
# stream. Collected with the session, because a model call that fails shows
# here (below).
GATEWAY_LOG="$OPENCLAW/gateway.log"
# Where the gateway writes its rolling JSON log by default (its docs, logging).
GATEWAY_FILE_LOGS=/tmp/openclaw
# Loopback only; the port is OpenClaw's default.
GATEWAY_PORT=18789
gateway_pid=

collect_session() {
  mkdir -p /output/session

  # The sessions, transcripts and tool results, in each agent's SQLite
  # database under the state's `agents/`, copied as they are, with any
  # write-ahead file beside them.
  if [[ -d $OPENCLAW_STATE_DIR/agents ]]; then
    if ! cp -R "$OPENCLAW_STATE_DIR/agents" /output/session/agents 2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the openclaw agents' >>"$COLLECTION_ERRORS"
    fi
  fi

  # The gateway's own output and its JSON log. Measured: a model request that
  # fails -- refused, or answered 401 -- reaches the ACP stream only as a turn
  # that ended with nothing said; the request, its status and the provider's
  # answer are written here.
  if [[ -f $GATEWAY_LOG ]]; then
    if ! cp "$GATEWAY_LOG" /output/session/gateway.log 2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the openclaw gateway output' >>"$COLLECTION_ERRORS"
    fi
  fi
  if [[ -d $GATEWAY_FILE_LOGS ]]; then
    if ! cp -R "$GATEWAY_FILE_LOGS" /output/session/logs 2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the openclaw gateway logs' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

# The gateway is ours to start and so ours to end, once the agent has gone,
# and it has stopped writing its databases before they are copied. Measured:
# idle, it stops cleanly in under a second on SIGTERM. After a stop from
# outside its drain can take minutes and the stop's grace is shorter, so it is
# killed instead: what it committed is in its database and write-ahead file,
# which SQLite reads back as after any crash. A stop that arrives during the
# wait ends the wait early (the trap runs), so a gateway still running after
# it is killed too.
stop_gateway() {
  [[ -n $gateway_pid ]] || return 0
  local status=
  if (( ! stopped )); then
    kill -TERM "$gateway_pid" 2>/dev/null || return 0
    wait "$gateway_pid" 2>/dev/null
    status=$?
  fi
  if kill -0 "$gateway_pid" 2>/dev/null; then
    kill -KILL "$gateway_pid" 2>/dev/null
    wait "$gateway_pid" 2>/dev/null
    status=$?
  fi
  say "the openclaw gateway exited ${status:-before it was stopped}"
}

# The gateway did not come up. Starting it is our step, so this is the run
# never starting, not the agent failing; what the gateway said is in the notes.
gateway_not_started() {
  say "the openclaw gateway $1; its output:"
  cat "$GATEWAY_LOG" >>"$NOTES" 2>/dev/null
  printf '%s\n' \
    "the OpenClaw gateway $1, so the agent was never started" \
    >>"$NEVER_STARTED"
  exit 1
}

# Each provider is asked on the API the credential gateway meters -- Anthropic
# Messages, OpenAI Responses or Gemini generateContent -- in OpenClaw's names
# for them. OpenClaw appends the API's own path to `baseUrl`: `/v1/messages`
# to an Anthropic-style host, `/responses` to an OpenAI-style one, which ends
# in `/v1` already, and `/models/<model>:streamGenerateContent` to Google's,
# so Google's carries its API version. DeepSeek is asked through its
# Anthropic-compatible API: the gateway serves DeepSeek on no other.
choose_handed_provider
case $provider in
  anthropic | deepseek) api=anthropic-messages path= ;;
  google) api=google-generative-ai path=/v1beta ;;
  *) api=openai-responses path= ;;
esac
base_url_value=${!url_variable}
probe_gateway "${base_url_value%/v1}"

model=$(cat /input/model)

# OpenClaw's configuration, written to the container-local path above. The
# base URL and the run token are not in it: OpenClaw substitutes `${NAME}` in
# its configuration from the environment (its docs, environment), so the file
# names the variables. The gateway replaces whichever credential header the
# client sends, so only the path and the API's shape matter.
#
# - `models.providers`: the run's provider as a custom one on its API (above),
#   its one model the run's, which is the agent's model. `replace`, so no
#   other provider's catalogue is offered.
# - `agents.defaults.workspace` is /workspace, so the agent works in the
#   project and reads its AGENTS.md as the other agents do; `skipBootstrap`
#   keeps OpenClaw from seeding its persona files (SOUL.md, BOOTSTRAP.md and
#   the rest) into the project. Measured: nothing is written to /workspace by
#   the gateway starting or by a session opening.
# - `tools.exec.mode: full` runs every command without asking, as nobody is
#   there to approve one. It is OpenClaw's default with no sandbox (its docs,
#   exec); said here so it does not depend on that.
# - `utilityModel: ""`: OpenClaw's short internal tasks, a session title among
#   them, use the run's model. Unset, they go to the provider's own small model
#   (its docs, models: OpenAI's `gpt-5.6-luna`, Anthropic's
#   `claude-haiku-4-5`), a model the run was not given: measured, OpenAI's
#   answered 404, as Azure serves only the deployments it has.
# - no heartbeat, and dreaming off: both start agent turns on their own
#   schedule, which have no place in a recorded run. OpenClaw 2026.11.6
#   retired `agents.defaults.heartbeat` for automation jobs and refuses to
#   start on a configuration that still names it (exit 78). Measured on
#   2026.11.6: a gateway started on this configuration has no automations.
# - update checks off: `update.checkOnStart: false` is the documented switch
#   that sends nothing to OpenClaw's servers; automatic updates off too.
# - `gateway`: local, on loopback, with a token that exists only in this
#   container's environment, for the ACP bridge to connect with.
#
# The run's own MCP servers go in the same configuration's `mcp.servers`, in
# OpenClaw's shapes: a command with its arguments, or a URL with its
# transport (runtime LLD 7.2). The ACP bridge refuses them per session.
servers='{"mcpServers":{}}'
if prepare_mcp_servers /tmp/argus-run-mcp.json; then
  servers=$(</tmp/argus-run-mcp.json) || mcp_servers_not_written
fi
mkdir -p "$OPENCLAW" || mcp_servers_not_written
if ! jq -n \
    --arg provider "$provider" --arg model "$model" \
    --arg api "$api" \
    --arg baseUrl "\${${url_variable}}${path}" --arg apiKey "\${${key_variable}}" \
    --argjson port "$GATEWAY_PORT" --argjson servers "$servers" '{
      gateway: { mode: "local", bind: "loopback", port: $port, auth: { mode: "token" } },
      update: { checkOnStart: false, auto: { enabled: false } },
      models: {
        mode: "replace",
        providers: { ($provider): {
          baseUrl: $baseUrl, apiKey: $apiKey, api: $api,
          models: [{ id: $model, name: $model }]
        } }
      },
      agents: { defaults: {
        model: { primary: "\($provider)/\($model)" },
        workspace: "/workspace",
        skipBootstrap: true,
        utilityModel: ""
      } },
      tools: { exec: { mode: "full" } },
      plugins: { entries: { "memory-core": { config: { dreaming: { enabled: false } } } } },
      mcp: { servers: ($servers.mcpServers | map_values(
        if .type == "stdio" then
          { command: .command, args: (.args // []) }
          + (if .env then { env: .env } else {} end)
        else
          { url: .url, transport: (if .type == "sse" then "sse" else "streamable-http" end) }
          + (if .headers then { headers: .headers } else {} end)
        end)) }
    }' >"$OPENCLAW_CONFIG_PATH" 2>>"$NOTES"; then
  say 'could not write the openclaw configuration'
  printf '%s\n' \
    'the OpenClaw configuration could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# The token the ACP bridge connects to the gateway with, made here and held
# only in the environment of this container's processes.
OPENCLAW_GATEWAY_TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
export OPENCLAW_GATEWAY_TOKEN
# Automatic updates and Bonjour advertising off, by their documented
# variables: neither belongs in a recorded run.
export OPENCLAW_NO_AUTO_UPDATE=1 OPENCLAW_DISABLE_BONJOUR=1

record_version openclaw

refuse_if_stopped

# The gateway, headless, in the background. `gateway run` stays in the
# foreground of its own process and needs no service manager. Its output goes
# to its own file, never to the agent's stdout or stderr.
#
# The run's CA is trusted first, so the gateway -- which is what makes the
# model's calls -- inherits NODE_EXTRA_CA_CERTS; `run_agent` trusts it again
# for the driver, which is harmless.
if ! trust_run_ca 2>>"$NOTES"; then
  say "could not trust the run's CA"
  printf '%s\n' "the run's CA could not be trusted, so the agent was never started" \
    >>"$NEVER_STARTED"
  exit 1
fi
say 'starting the openclaw gateway'
openclaw gateway run </dev/null >"$GATEWAY_LOG" 2>&1 &
gateway_pid=$!

# Ready is the gateway's own `/readyz` answering 200 (its docs, health):
# startup has settled and the agent's database is admitted. Measured: about
# four seconds after it starts. A gateway that exits first -- an invalid
# configuration exits 78 -- never started.
until curl --silent --fail --output /dev/null \
    "http://127.0.0.1:${GATEWAY_PORT}/readyz" 2>/dev/null; do
  if ! kill -0 "$gateway_pid" 2>/dev/null; then
    wait "$gateway_pid"
    gateway_not_started "exited $? before it was ready"
  fi
  refuse_if_stopped
  sleep 0.5
done
say "the openclaw gateway is ready; starting openclaw with model ${provider}/${model}"

# `acp` is OpenClaw's ACP bridge on its stdio, which keeps one session live
# across turns so a question can be answered inside it (the driver's adapter,
# driver/adapter.ts). It reads the gateway's port and token from the
# configuration and environment above. The two variables keep its banner and
# notes off stdout, as OpenClaw's own ACP docs set them.
export OPENCLAW_HIDE_BANNER=1 OPENCLAW_SUPPRESS_NOTES=1
run_agent openclaw openclaw acp

stop_gateway
collect_session
mark_session_collected
record_changes
exit_as_agent
