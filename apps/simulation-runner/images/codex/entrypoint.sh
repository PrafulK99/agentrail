#!/usr/bin/env bash
# The Codex launch. Same contract as every other run image, and a different
# body -- which is the argument for the image being the plugin boundary rather
# than a case in the runner. What every agent does around its launch is the
# base image's entrypoint-lib.sh.
#
# The login step below cannot be skipped. Given a valid key in an environment
# variable and no login, the provider reports a missing authorization header,
# because `codex login` writes an auth file and without that file Codex has no
# credential to attach. One line.
#
# Measured, not assumed: `codex login --with-api-key` does NOT check the key
# with the provider -- it writes it to a file and reports success. A key the
# provider rejects therefore fails at the agent's own request, exits 1 with the
# 401 in its stderr, and IS an agent failure. What reaches never-started is
# the login step itself failing, which means it could not write that file: a
# home directory this user cannot write. That is the class that already cost
# this project once, when a Linux bind mount preserved an ownership macOS had
# been quietly rewriting.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

# `codex login` writes the credential to disk, and that disk is a bind mount on
# the host. Nothing needs it once the agent has exited, so it does not outlive
# the run. This is agent knowledge -- the path, and the fact that a file exists
# at all -- so it belongs here rather than in the runner.
#
# A container SIGKILLed after the stop grace expires never reaches this, so the
# file can survive a hard kill. The credential gateway is what makes that
# harmless, by replacing the key with a token worth nothing outside its run.
discard_credential() {
  rm -f "$HOME/.codex/auth.json"
  # Codex also snapshots the shell environment, and the credential is in the
  # environment, so the key lands here in plain text too. Neither file is
  # collected into /output, but neither needs to outlive the agent either.
  rm -rf "$HOME/.codex/shell_snapshots"
}

collect_session() {
  mkdir -p /output/session

  # The rollout files -- Codex's own record of the session -- and the prompt
  # history. Deliberately NOT the whole home directory: Codex keeps a full git
  # clone of a plugin marketplace under .codex/.tmp, which is megabytes of
  # source that has nothing to do with the run.
  if [[ -d $HOME/.codex/sessions ]]; then
    if ! cp -R "$HOME/.codex/sessions" /output/session/sessions \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy .codex/sessions' >>"$COLLECTION_ERRORS"
    fi
  fi
  if [[ -f $HOME/.codex/history.jsonl ]]; then
    if ! cp "$HOME/.codex/history.jsonl" /output/session/ \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy .codex/history.jsonl' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

# `set -u` turns an unset variable into an abort wherever it is first
# expanded, and an abort is exit 1 with no file written. Measured, not reasoned
# about: without this check, a container handed ANTHROPIC_* instead of
# OPENAI_* exits 1 at the `-c openai_base_url` expansion with nothing in
# /output/never-started.
require_environment OPENAI_API_KEY OPENAI_BASE_URL
# The run's own base URL, less the `/v1` the provider's clients append to.
probe_gateway "${OPENAI_BASE_URL%/v1}"

# Without this, every request leaves without an authorization header.
if ! printf '%s' "${OPENAI_API_KEY}" | codex login --with-api-key >>"$NOTES" 2>&1; then
  say 'codex login failed'
  # The command's own output is already in the notes; this file is what tells
  # the runner the agent never ran, so the run is one that could not start and
  # is tried again rather than one blamed on an agent that never executed.
  printf '%s\n' 'codex login failed, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
fi

record_version codex

# The run's own MCP servers as `-c mcp_servers.<name>.<key>=<TOML>` flags,
# beside `openai_base_url` and for the same reason: flags, not a file on the
# host's disk (runtime LLD 7.2). JSON's strings and arrays are TOML's too; a
# table is written inline. Codex splits the key on every dot, quoted or not,
# and refuses to start on a name like `io.ledgerline/payouts` or a server's
# URL, so a name keeps only letters, digits, `_` and `-`, the rest as `_`.
# A name that becomes one an earlier server already has gets its position
# (from 0) added, as `io_ledgerline_payouts_1`, so two never share one entry.
mcp_flags=()
if prepare_mcp_servers /tmp/argus-run-mcp.json; then
  jq -j '
    def table: "{" + (to_entries | map("\(.key | tojson) = \(.value | tojson)") | join(", ")) + "}";
    def safe: gsub("[^A-Za-z0-9_-]"; "_");
    .mcpServers | to_entries | . as $all | to_entries[]
    | (.value.key | safe) as $base
    | (if ($all[:.key] | map(.key | safe) | index($base)) == null
       then $base else "\($base)_\(.key)" end) as $name
    | .value.value
    | (if .type == "stdio" then
         { command: (.command | tojson) }
         + (if .args then { args: (.args | tojson) } else {} end)
         + (if .env then { env: (.env | table) } else {} end)
       else
         { url: (.url | tojson) }
         + (if .headers then { http_headers: (.headers | table) } else {} end)
       end)
    | to_entries[] | "-c\u0000mcp_servers.\($name).\(.key)=\(.value)\u0000"
  ' /tmp/argus-run-mcp.json >/tmp/argus-mcp-flags 2>>"$NOTES" \
    || mcp_servers_not_written
  mapfile -d '' mcp_flags </tmp/argus-mcp-flags
fi

model=$(cat /input/model)
# The login has already written the credential, so it goes before a stop that
# arrived during the checks ends the run.
if (( stopped )); then
  discard_credential
fi
refuse_if_stopped
say "starting codex with model ${model}"

# `app-server` is Codex over JSON-RPC on its stdio, which keeps one thread
# live across turns so a question can be answered inside it (the driver's
# adapter, driver/adapter.ts). The approval policy and the full-access sandbox
# are set on the thread there: the container is already the isolation, and a
# second sandbox inside it would deny the agent the package installs and
# builds a real user's agent performs. Measured: it needs no git repository
# to start in an empty workspace.
#
# `-c openai_base_url` is the whole of the agent knowledge in this line, and
# the reason it is here rather than in the runner: Codex does NOT read the
# OPENAI_BASE_URL environment variable. Measured -- with the variable set and
# nothing else, it opens wss://api.openai.com/v1/responses and the credential
# gateway never sees the call. A configuration key is the only thing that
# redirects it, so the image reads the conventional variable and passes it on.
#
# Passed as a flag rather than written into ~/.codex/config.toml, which also
# works: the flag leaves the run token in argv inside a container the agent is
# already inside, while the file would leave it on the host's disk for as long
# as the run directory survives -- and a directory whose record is incomplete
# survives indefinitely.
#
# `-c web_search="live"` is live web search, which a developer's agent has.
# The full-access sandbox already makes live search Codex's default, by a
# documented rule of its own; naming it keeps the mode from changing silently
# with that rule, because the record does not say which mode a run used.
# Measured: the app-server obeys this key, and a run searched the web.
run_agent codex codex app-server \
  -c openai_base_url="${OPENAI_BASE_URL}" \
  -c web_search="live" \
  "${mcp_flags[@]}"

collect_session
mark_session_collected
discard_credential
record_changes
exit_as_agent
