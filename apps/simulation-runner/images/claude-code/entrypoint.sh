#!/usr/bin/env bash
# The Claude Code launch. This file holds every piece of knowledge that is
# specific to this agent: how it is started, what it needs before it will
# attach a credential, and which paths under its home are worth keeping.
# Everything every agent does around its launch -- the output files, stop
# handling, the gateway probe, the patch -- is the base image's
# entrypoint-lib.sh.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

collect_session() {
  mkdir -p /output/session

  # The transcript and, crucially, the tool results Claude Code offloads to
  # disk rather than putting in the event stream. A result over roughly 2 KB
  # is written to a file here and only a preview reaches stdout, so without
  # this copy every large result in the record would be a stub.
  if [[ -d $HOME/.claude/projects ]]; then
    if ! cp -R "$HOME/.claude/projects" /output/session/projects \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy .claude/projects' >>"$COLLECTION_ERRORS"
    fi
  fi

  # What the agent recorded about its own configuration. Cheap, and it
  # explains settings the event stream does not mention.
  for settings in "$HOME"/.claude.json "$HOME"/.claude/*.json; do
    [[ -f $settings ]] || continue
    if ! cp "$settings" /output/session/ 2>>"$COLLECTION_ERRORS"; then
      printf 'could not copy %s\n' "$settings" >>"$COLLECTION_ERRORS"
    fi
  done

  return 0
}

# This agent reads both variables itself rather than through this script, so
# an absent one is not a shell abort -- it is the agent starting with no model
# access and failing at its own request, which the runner would record as
# `agent_failed`.
require_environment ANTHROPIC_API_KEY ANTHROPIC_BASE_URL
probe_gateway "${ANTHROPIC_BASE_URL}"
record_version claude

model=$(cat /input/model)

# The run's model for every `claude` in this container, not only the one
# started below. `--model` reaches that process alone, while the run's token
# and gateway address reach every process the agent starts. A `claude` the
# agent runs itself, with no model named, took Claude Code's default -- Opus
# 5.5 on an API key -- through the run's own token: measured on prod run
# 01a1e333-4c53-7ac4-9da3-50346954af81 (2026-11-16), Haiku with 22 Opus calls
# from 20 nested sessions. A `claude --model` the agent names itself still
# wins over this, as Claude Code's documented order says.
export ANTHROPIC_MODEL="${model}"

# How the agent's own ask tool reaches the run's persona: a PreToolUse hook on
# `AskUserQuestion` that hands the call to the driver and gives the tool the
# persona's reply as its answers (driver/hook-questions.ts says how). Its
# timeout is the run's, not Claude Code's own default of ten minutes, which
# would cut a slow persona short.
#
# Passed with --settings, never written into ~/.claude/settings.json: a
# prepared repository's home may already hold one, and the agent must run with
# the settings it was given. Claude Code reads --settings as one more level
# above the user's and the project's files: a key it sets wins, every other
# key keeps its value, and hooks from every level all run. Measured on
# 2026-10-19 with this image's Claude Code: a user settings file's own
# AskUserQuestion hook and this one both fired on the same call.
#
# And a permission-prompt tool that allows everything. Measured: under
# --dangerously-skip-permissions it is never called, but without one Claude
# Code leaves `AskUserQuestion` out under --print, and the agent can only ask
# in plain text.
#
# Both files are in /tmp, not the home, because the home is the host's disk
# and the customer's. Writing either is our step, so its failure is too.
if ! printf '%s\n' '{"hooks":{"PreToolUse":[{"matcher":"AskUserQuestion","hooks":[{"type":"command","command":"node /usr/local/lib/argus/claude-code/driver/hook.ts","timeout":86400}]}]}}' \
      >/tmp/argus-claude-settings.json 2>>"$NOTES" \
    || ! printf '%s\n' '{"mcpServers":{"argus":{"command":"node","args":["/usr/local/lib/argus/claude-code/driver/approve-tool.ts"]}}}' \
      >/tmp/argus-mcp.json 2>>"$NOTES"; then
  say 'could not write the ask hook or the permission tool'
  printf '%s\n' \
    'the ask hook or the permission tool could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

# The run's own MCP servers -- Playwright MCP on its browser, the product's
# -- beside the permission tool, in the same file.
add_mcp_servers /tmp/argus-mcp.json

refuse_if_stopped
say "starting claude with model ${model}"

# stream-json in as well as out, which keeps the agent waiting for its next
# message after each turn instead of exiting: the driver writes the prompt as
# the first message and each persona reply as the next.
run_agent claude-code claude \
  --print \
  --verbose \
  --input-format stream-json \
  --output-format stream-json \
  --model "${model}" \
  --dangerously-skip-permissions \
  --settings /tmp/argus-claude-settings.json \
  --mcp-config /tmp/argus-mcp.json \
  --permission-prompt-tool mcp__argus__approve

collect_session
mark_session_collected
record_changes
exit_as_agent
