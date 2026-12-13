#!/usr/bin/env bash
# The OpenCode launch. What every agent does around its launch is the base
# image's entrypoint-lib.sh; this holds what is OpenCode's own: which provider
# it was handed, how it is told the gateway's address, how it is started, and
# which of its files are the session.
#
# Unlike Claude Code and Codex, one OpenCode image serves every provider it
# knows: Anthropic, OpenAI, Google, xAI, DeepSeek and Meta. The control plane
# hands it one provider's variables, by the provider of the model the run
# froze, and the model is named to OpenCode as `<provider>/<model>`.
set -u -o pipefail

source /usr/local/lib/argus-entrypoint-lib.sh

DATA="$HOME/.local/share/opencode"

collect_session() {
  mkdir -p /output/session

  # Each session, through OpenCode's own export: its messages and every part
  # of them, as JSON. The sessions live in a SQLite database whose recent
  # writes may still be in its write-ahead file, so the export is what reads
  # them whole.
  local sessions id
  if ! sessions=$(cd /workspace && opencode session list --format json \
      2>>"$COLLECTION_ERRORS"); then
    printf '%s\n' 'could not list the opencode sessions' >>"$COLLECTION_ERRORS"
  else
    while IFS= read -r id; do
      [[ -n $id ]] || continue
      if ! (cd /workspace && opencode export "$id") \
          >"/output/session/${id}.json" 2>>"$NOTES"; then
        printf 'could not export opencode session %s\n' "$id" >>"$COLLECTION_ERRORS"
      fi
    done < <(jq -r '.[].id' <<<"$sessions" 2>>"$COLLECTION_ERRORS")
  fi

  # A tool output over OpenCode's limit is cut short in its stream and in the
  # export, and kept whole here; the cut-short output names the file. Without
  # this copy every large output in the record would be a stub.
  if [[ -d $DATA/tool-output ]]; then
    if ! cp -R "$DATA/tool-output" /output/session/tool-output \
        2>>"$COLLECTION_ERRORS"; then
      printf '%s\n' 'could not copy opencode tool-output' >>"$COLLECTION_ERRORS"
    fi
  fi

  return 0
}

choose_handed_provider
token=${!key_variable}
address=${!url_variable}
probe_gateway "${address%/v1}"

# The address OpenCode's client for this provider is given, and the client
# package, where the provider's own would use a wire the gateway cannot
# count. Measured on 1.19.5 (the gateway counts tokens only in Anthropic
# Messages, OpenAI Responses and Gemini streams):
# - Anthropic's and Google's clients take the base URL with the API version
#   their provider's own clients append themselves.
# - xAI's own client asks Chat Completions, which the gateway forwards but
#   cannot count; OpenAI's client on the same address asks Responses.
# - DeepSeek's own client asks Chat Completions, which the gateway does not
#   serve for DeepSeek; Anthropic's client asks its Anthropic-compatible
#   Messages API, to which the gateway adds DeepSeek's prefix.
# A client package is set on the run's model, not the provider: OpenCode
# ignores a provider-level one for the models its catalogue lists.
client=
case $provider in
  anthropic) base_url="${address}/v1" ;;
  google) base_url="${address}/v1beta" ;;
  xai) base_url=$address client=@ai-sdk/openai ;;
  deepseek) base_url="${address}/v1" client=@ai-sdk/anthropic ;;
  *) base_url=$address ;;
esac

model=$(cat /input/model)

# OpenCode reads its provider's address and key from its configuration, so
# the gateway's address and the run token go there -- through the
# environment, never a file: a file would leave the token on the host's disk
# for as long as the run directory survives. `permission: allow` because a
# run has nobody to approve a tool; sharing and self-updating are off because
# neither belongs in a recorded run.
#
# The run's own MCP servers go in the same configuration's `mcp` block, in
# OpenCode's shapes: `local` with the command as an array, `remote` with a
# URL (runtime LLD 7.2).
servers='{"mcpServers":{}}'
if prepare_mcp_servers /tmp/argus-run-mcp.json; then
  servers=$(</tmp/argus-run-mcp.json) || mcp_servers_not_written
fi
#
# The run's model is named in the provider's `models` too, so a model the
# catalogue OpenCode carries does not list yet is still one it will ask for.
OPENCODE_CONFIG_CONTENT=$(jq -n \
  --arg provider "$provider" --arg url "$base_url" --arg token "$token" \
  --arg model "$model" --arg client "$client" \
  --argjson servers "$servers" '{
    provider: {($provider): {
      options: {baseURL: $url, apiKey: $token},
      models: {($model): (if $client == "" then {}
        else {provider: {npm: $client}} end)}
    }},
    permission: "allow",
    share: "disabled",
    autoupdate: false,
    mcp: ($servers.mcpServers | map_values(
      if .type == "stdio" then
        { type: "local", command: ([.command] + (.args // [])), enabled: true }
        + (if .env then { environment: .env } else {} end)
      else
        { type: "remote", url: .url, enabled: true }
        + (if .headers then { headers: .headers } else {} end)
      end))
  }')
export OPENCODE_CONFIG_CONTENT

# OpenCode's web search is off unless this is set, and a developer's agent
# searches the web. Measured: without it the agent said it had no search tool
# and scraped a search engine's page through its fetch tool instead. It
# searches through Exa's hosted service, which needs no key, from inside the
# container, so the network record shows each search's connection.
export OPENCODE_ENABLE_EXA=1

record_version opencode

refuse_if_stopped
say "starting opencode with model ${provider}/${model}"

# `serve` is OpenCode's own HTTP server, in /workspace, which keeps one
# session live across turns so a question can be answered inside it. The
# driver's adapter (driver/adapter.ts) creates the session, sends each message
# with the model `${provider}/${model}` -- it chooses the provider as this
# script did, by the address it was handed -- and relays the server's event
# stream as the run's stdout. Measured: those events carry the reasoning
# parts that `opencode run` printed only under --thinking. The port is only
# ever reached from inside this container.
run_agent opencode opencode serve --port 4096

collect_session
mark_session_collected
record_changes
exit_as_agent
