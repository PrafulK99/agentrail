#!/usr/bin/env bash
# The Antigravity launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is Antigravity's own: how it is
# pointed at the gateway, where its files go, how it is started, and which of
# its files are the session.
#
# Antigravity runs Gemini models only, so the control plane hands it Google's
# variables: the run token as GEMINI_API_KEY and the gateway's address for
# this run as GOOGLE_GEMINI_BASE_URL. Measured: agy reads both from the
# environment and sends every model call to
# `<GOOGLE_GEMINI_BASE_URL>/v1beta/models/<model>:streamGenerateContent?alt=sse`
# with the token in `x-goog-api-key`, so no real Google credential is ever in
# this container.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# Everything agy keeps -- its settings, its MCP servers, its conversations and
# its log -- under one directory in the container, not under the home, which
# is the host's disk. Measured: a model call that fails in transport puts its
# URL, run token included, into the conversation's database and the log, so
# a home directory would keep the token for as long as the run directory
# survives. `--gemini-dir` below moves the whole `~/.gemini` tree here, and
# the home is left untouched (measured).
AGY=/tmp/argus-antigravity
DATA="$AGY/antigravity-cli"

collect_session() {
  mkdir -p /output/session

  # The conversation as agy keeps it: its SQLite database (with any
  # write-ahead file beside it), the transcript and the artifacts the agent
  # wrote under `brain/`, what it remembered under `implicit/`, and the titles
  # it gave each conversation.
  local kept
  for kept in conversations brain implicit conversation_summaries.db; do
    [[ -e $DATA/$kept ]] || continue
    if ! cp -R "$DATA/$kept" "/output/session/$kept" 2>>"$COLLECTION_ERRORS"; then
      printf 'could not copy antigravity %s\n' "$kept" >>"$COLLECTION_ERRORS"
    fi
  done

  return 0
}

require_environment GEMINI_API_KEY GOOGLE_GEMINI_BASE_URL
probe_gateway "${GOOGLE_GEMINI_BASE_URL}"

# `modelProvider: "gemini"` is what makes agy use GEMINI_API_KEY instead of a
# Google sign-in; without it `session/new` answers "Authentication required"
# (measured). A settings file that is not valid JSON falls back the same way,
# so it is written by jq. `artifactReviewPolicy: always-proceed` because an
# implementation plan otherwise waits for a review nobody is there to give:
# since 1.3.2, --dangerously-skip-permissions approves tools only, and plans
# wait for review again (agy's changelog).
if ! mkdir -p "$DATA" "$AGY/config" 2>>"$NOTES" \
    || ! jq -n '{modelProvider: "gemini", artifactReviewPolicy: "always-proceed"}' \
      >"$DATA/settings.json" 2>>"$NOTES"; then
  say 'could not write the antigravity settings'
  printf '%s\n' \
    'the antigravity settings could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# The run's own MCP servers go into the file agy reads them from, in agy's
# shapes: a local server by `command`, a remote one by `serverUrl` (runtime
# LLD 7.2). Measured: agy starts Playwright MCP from this file and lists its
# tools. agy documents only Streamable HTTP for remote servers; an `sse`
# server is written the same way and connects only if it also speaks that.
if prepare_mcp_servers /tmp/argus-run-mcp.json; then
  jq '{ mcpServers: (.mcpServers | map_values(
      if .type == "stdio" then
        { command: .command }
        + (if .args then { args: .args } else {} end)
        + (if .env then { env: .env } else {} end)
      else
        { serverUrl: .url }
        + (if .headers then { headers: .headers } else {} end)
      end)) }' /tmp/argus-run-mcp.json >"$AGY/config/mcp_config.json" 2>>"$NOTES" \
    || mcp_servers_not_written
fi

# Its own background self-updater stays off: a run records the version the
# image was built with, and nothing should change it mid-run.
export AGY_CLI_DISABLE_AUTO_UPDATE=true

record_version agy

model=$(cat /input/model)
refuse_if_stopped
say "starting antigravity with model ${model}"

# `acp` is agy over the Agent Client Protocol on its stdio, which keeps one
# session live across turns so a question can be answered inside it (the
# driver's adapter, driver/adapter.ts, which also chooses the model).
# --dangerously-skip-permissions approves every tool, as no one is there to
# approve one; its telemetry stays on, as in the other images and a real
# user's install, and the network record captures it; --gemini-dir keeps its
# files in the container (above); --log-file keeps its log there too -- it is
# not collected, as it is agy's narration and can hold the token in a failed
# call's URL.
run_agent antigravity agy acp \
  --dangerously-skip-permissions \
  --gemini-dir "$AGY" \
  --log-file "$AGY/acp.log"

collect_session
mark_session_collected
record_changes
exit_as_agent
