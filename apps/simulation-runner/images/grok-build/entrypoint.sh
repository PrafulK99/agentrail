#!/usr/bin/env bash
# The Grok Build launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is Grok's own: how it is pointed
# at the gateway, how it is started, and which of its files are the session.
#
# One image serves five providers: xAI, whose models Grok runs natively, and
# Anthropic, OpenAI, DeepSeek and Meta through Grok's own custom models
# ("bring your own key", its user guide's 11-custom-models.md). The control
# plane hands it one provider's variables, <P>_API_KEY (a run token) and
# <P>_BASE_URL (the gateway's address for this run), by the provider of the
# model the run froze; /input/model holds the model's bare id.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# Grok's home -- its configuration, its model list, its logs and its sessions
# -- inside the container rather than under /home/agent, which is the host's
# disk. Measured on 1.0.77: it writes the token-bearing base URL into
# `models_cache.json` and `logs/unified.jsonl` there, so in the home those
# would outlive the run, a hard kill included. Only the sessions are copied
# out.
export GROK_HOME=/tmp/grok

collect_session() {
  mkdir -p /output/session

  # Each session as Grok keeps it, one folder per working directory and one
  # per session: its update stream, the messages sent to the model, its
  # system prompt, and `mcp/`, where an MCP tool output too long for the
  # stream is kept whole and named. Not the rest of the home: Grok's own docs,
  # its model list and its logs, which carry the token-bearing URL.
  if [[ -d $GROK_HOME/sessions ]]; then
    if ! cp -R "$GROK_HOME/sessions" /output/session/sessions \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy the grok sessions' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

model=$(cat /input/model)

# The provider is the one whose address we were handed. None is a run with no
# model access, which is ours to report rather than the agent's.
if [[ -n ${XAI_BASE_URL-} ]]; then
  provider=xai
  require_environment XAI_API_KEY XAI_BASE_URL
  # The run's own base URL, less the `/v1` the provider's clients append to.
  probe_gateway "${XAI_BASE_URL%/v1}"
  # The gateway for both of Grok's xAI addresses: the API its key calls, and
  # the model list and inference, which otherwise go to Grok's own proxy.
  # Measured: with both set, the model list, the key check and every model
  # call went to the gateway with the token as the bearer. The model is
  # pinned to the Responses API in /etc/grok/managed_config.toml.
  export GROK_XAI_API_BASE_URL=$XAI_BASE_URL
  export GROK_MODELS_BASE_URL=$XAI_BASE_URL
elif [[ -n ${ANTHROPIC_BASE_URL-} ]]; then
  provider=anthropic
  require_environment ANTHROPIC_API_KEY ANTHROPIC_BASE_URL
  probe_gateway "${ANTHROPIC_BASE_URL}"
  key_variable=ANTHROPIC_API_KEY
  base_url="${ANTHROPIC_BASE_URL}/v1"
  backend=messages
elif [[ -n ${OPENAI_BASE_URL-} ]]; then
  provider=openai
  require_environment OPENAI_API_KEY OPENAI_BASE_URL
  probe_gateway "${OPENAI_BASE_URL%/v1}"
  key_variable=OPENAI_API_KEY
  base_url=$OPENAI_BASE_URL
  backend=responses
elif [[ -n ${DEEPSEEK_BASE_URL-} ]]; then
  # DeepSeek through its Anthropic-compatible API: the gateway serves
  # DeepSeek's `/anthropic` routes only.
  provider=deepseek
  require_environment DEEPSEEK_API_KEY DEEPSEEK_BASE_URL
  probe_gateway "${DEEPSEEK_BASE_URL}"
  key_variable=DEEPSEEK_API_KEY
  base_url="${DEEPSEEK_BASE_URL}/v1"
  backend=messages
elif [[ -n ${META_BASE_URL-} ]]; then
  # Meta through its Anthropic-compatible API, which it serves beside its
  # OpenAI one. Measured on 1.0.77: on the Responses API every turn failed,
  # as Grok refuses Meta's `created_at` ("invalid type: floating point
  # `1794622224.0`, expected u64").
  provider=meta
  require_environment META_API_KEY META_BASE_URL
  probe_gateway "${META_BASE_URL%/v1}"
  key_variable=META_API_KEY
  base_url=$META_BASE_URL
  backend=messages
else
  say 'missing from the environment: XAI_BASE_URL, ANTHROPIC_BASE_URL, OPENAI_BASE_URL, DEEPSEEK_BASE_URL or META_BASE_URL'
  printf '%s\n' \
    'no provider API key and base URL (XAI, ANTHROPIC, OPENAI, DEEPSEEK or META) are set, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# Grok's own configuration for the run, in its home inside the container.
# The session title and summary go to the run's model: Grok's default for
# them is a Grok model (measured on 1.0.77: grok-4.6), which would otherwise
# be sent to whichever provider the run is on. Any other provider's model is
# one of Grok's custom models, on the API the gateway counts its usage from
# -- Anthropic Messages for Anthropic, DeepSeek and Meta, OpenAI Responses
# for OpenAI -- keyed by the run token from the provider's own variable.
# The address holds the token, and this file stays in the container.
if ! {
  mkdir -p "$GROK_HOME" &&
    {
      printf '[models]\nsession_summary = "%s"\n' "$model"
      if [[ $provider != xai ]]; then
        printf '\n[model."%s"]\nmodel = "%s"\nbase_url = "%s"\napi_backend = "%s"\nenv_key = "%s"\n' \
          "$model" "$model" "$base_url" "$backend" "$key_variable"
      fi
    } >"$GROK_HOME/config.toml"
} 2>>"$NOTES"; then
  say 'could not write the grok config.toml'
  printf '%s\n' \
    'the grok config.toml could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# Nothing leaves for xAI's own services: no telemetry, trace upload or
# feedback, and no self-update in the middle of a recorded run.
export GROK_TELEMETRY_ENABLED=0
export GROK_TELEMETRY_TRACE_UPLOAD=0
export GROK_TELEMETRY_MIXPANEL_ENABLED=0
export GROK_TRACE_UPLOAD=0
export GROK_FEEDBACK_ENABLED=0
export GROK_DISABLE_AUTOUPDATER=1

# The workspace is trusted, as the developer's own repository is. Without
# this a headless Grok treats a repository holding its own configuration as
# untrusted and ignores that configuration, which no developer's run would.
export GROK_FOLDER_TRUST=0

# The run's own MCP servers, for the driver to hand Grok in `session/new`
# (driver/main.ts): through the protocol, not a file of Grok's, so a server's
# headers and environment are not written into its configuration.
# A run with none writes no file, and the driver hands Grok none.
prepare_mcp_servers /tmp/argus-run-mcp.json || say 'the run has no MCP servers'

record_version grok

refuse_if_stopped
say "starting grok with model ${provider}/${model}"

# `agent stdio` is Grok over the Agent Client Protocol on its stdio, which
# keeps one session live across turns so a question can be answered inside it
# (the driver's adapter, driver/adapter.ts). --always-approve runs every tool
# without asking, as no one is there to approve one; --no-leader keeps the
# agent in this process rather than a shared leader that Grok's remote
# settings can turn on. Web search is on by default. Measured: its first
# model call offered `web_search` and `ask_user_question` among its tools.
run_agent grok-build grok agent --model "${model}" --always-approve --no-leader stdio

collect_session
mark_session_collected
record_changes
exit_as_agent
