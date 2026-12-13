#!/usr/bin/env bash
# The Pi launch. What every agent does around its launch is the base image's
# entrypoint-lib.sh; this holds what is Pi's own: which provider it was
# handed, how it is told the gateway's address, how it is started, and which
# of its files are the session.
#
# Like OpenCode, one Pi image serves every provider: Anthropic, OpenAI,
# Google, xAI, DeepSeek and Meta. The control plane hands it one provider's
# variables, by the provider of the model the run froze, and /input/model
# holds the model's bare name.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# Pi's whole configuration directory -- models.json, mcp.json, its sessions --
# moved off the agent's home into the container's own /tmp. models.json has
# to hold the gateway's address, and the run token is in that address: Pi
# resolves an environment variable in `apiKey` but not in `baseUrl` (measured
# on 1.5.2: `"baseUrl": "$DEEPSEEK_BASE_URL"` failed its request with
# "Invalid URL"), and the home is the host's disk, kept for as long as the run
# directory survives. A prepared home's own ~/.pi/agent is therefore not read.
export PI_CODING_AGENT_DIR=/tmp/argus-pi
# No call Pi makes by itself at start-up: the model catalogue refresh and the
# version check (PI_OFFLINE turns off both), and install telemetry with the
# provider attribution headers. None belongs in a recorded run's network.
export PI_OFFLINE=1
export PI_SKIP_VERSION_CHECK=1
export PI_TELEMETRY=0

collect_session() {
  mkdir -p /output/session

  # Each session as Pi wrote it: one JSONL file per session, grouped by
  # working directory. Pi appends every entry as it happens, so the file is
  # whole once the agent has gone.
  if [[ -d $PI_CODING_AGENT_DIR/sessions ]]; then
    if ! cp -R "$PI_CODING_AGENT_DIR/sessions" /output/session/sessions \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the pi sessions' >>"$COLLECTION_ERRORS"
    fi
  fi

  # What the run's MCP servers logged, which Pi appends here and nowhere else.
  if [[ -f $PI_CODING_AGENT_DIR/mcp.log ]]; then
    if ! cp "$PI_CODING_AGENT_DIR/mcp.log" /output/session/ \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the pi mcp.log' >>"$COLLECTION_ERRORS"
    fi
  fi

  # A tool output too long for the model is cut short in the stream and the
  # session, and kept whole in a file in the temporary directory that the
  # cut-short output names: `pi-bash-*` and `pi-mcp-*`, and `pi-codemode-*`
  # for a script's (Pi's own output-files.js). Without this copy every large
  # output in the record would be a stub.
  local output
  for output in "${TMPDIR:-/tmp}"/pi-bash-* "${TMPDIR:-/tmp}"/pi-mcp-* \
      "${TMPDIR:-/tmp}"/pi-codemode-*; do
    [[ -f $output ]] || continue
    if ! { mkdir -p /output/session/output-files \
        && cp "$output" /output/session/output-files/; } 2>>"$COLLECTION_ERRORS"; then
      printf 'could not copy %s\n' "$output" >>"$COLLECTION_ERRORS"
    fi
  done

  return 0
}

# The provider's name is the catalogue's, and Pi's: Pi's own provider of that
# name is the one routed through the gateway, and the key variable is the one
# Pi reads for it.
choose_handed_provider
# The gateway answers the run's own base URL, before any `/v1` suffix.
probe_gateway "${!url_variable%/v1}"

model=$(cat /input/model)

# The provider as Pi's `models.json` names one: the gateway's address as Pi's
# client for that provider takes it, and the key by the variable's name, which
# Pi reads from the environment at each request. Pi resolves `$VAR` in
# `apiKey` but not in `baseUrl`, so the address is written out (see
# PI_CODING_AGENT_DIR above). Anthropic's and DeepSeek's addresses have no
# suffix, because Pi's Anthropic client appends `/v1/messages` itself
# (measured: `<base>/v1/messages?beta=true`, the key as `x-api-key`);
# OpenAI's, xAI's and Meta's keep the `/v1` before Pi's `/responses`; Google's
# client takes the `/v1beta` before `models/<model>:streamGenerateContent`.
# Every one of those is a call the gateway meters.
#
# DeepSeek is the exception: Pi's own DeepSeek models speak Chat Completions,
# which the gateway cannot serve, so the run's model is the one entry, on
# Anthropic's API -- an entry with the same id replaces one (measured: the
# model came back with `api: "anthropic-messages"`).
#
# Pi's model catalogue as it was refreshed when the image was built (see the
# Dockerfile) goes beside it, because PI_OFFLINE stops the refresh at start
# and Pi's bundled catalogue lags it (gemini-4-carbon is missing from it).
# Writing either is our step, so its failure is too.
base_url=${!url_variable}
if [[ $provider == google ]]; then
  base_url="${base_url}/v1beta"
fi
if ! mkdir -p "$PI_CODING_AGENT_DIR" 2>>"$NOTES" \
    || ! cp /usr/local/share/argus-pi/models-store.json \
      "$PI_CODING_AGENT_DIR/models-store.json" 2>>"$NOTES" \
    || ! jq -n --arg provider "$provider" --arg url "$base_url" \
      --arg key "\$${key_variable}" --arg model "$model" '
      { providers: { ($provider): (
          { baseUrl: $url, apiKey: $key }
          + if $provider == "deepseek"
            then { api: "anthropic-messages", models: [{ id: $model }] }
            else {} end
      ) } }' >"$PI_CODING_AGENT_DIR/models.json" 2>>"$NOTES"; then
  say 'could not write the pi models.json'
  printf '%s\n' \
    'the pi models.json could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# The run's own MCP servers -- Playwright MCP on its browser, the product's --
# as Pi's user-level mcp.json, which takes the same `{ mcpServers }` shape
# (`stdio` with a command, `http` with a URL).
prepare_mcp_servers "$PI_CODING_AGENT_DIR/mcp.json" || true

record_version pi

refuse_if_stopped
say "starting pi with model ${provider}/${model}"

# `--mode rpc` keeps one session live across turns: JSON lines in on stdin,
# events out on stdout, until stdin closes. The driver's adapter
# (driver/adapter.ts) sends the prompt as the first `prompt` command and each
# persona reply as the next. Pi asks for no approval before a tool call, so
# nothing here turns one off.
run_agent pi pi --mode rpc --provider "${provider}" --model "${model}"

collect_session
mark_session_collected
record_changes
exit_as_agent
