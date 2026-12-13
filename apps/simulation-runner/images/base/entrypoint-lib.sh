# What every run image does around its agent, sourced by each agent's own
# entrypoint. Nothing here knows which agent it is: how the agent is launched,
# what it needs before it will attach a credential, and which paths under its
# home are worth keeping stay in that agent's script. The runner holds none of
# it and never will.
#
# The contract with the runner, in both directions:
#   in    /input/prompt, /input/model, the environment we were handed
#   out   one event per line on stdout, errors on stderr,
#         /output/session/ filled before exiting -- including on SIGTERM --
#         and /output/session-collected written once it is,
#         exit 0 only if the agent finished by itself, or the persona
#         could not answer it

# Our own narration goes to its own file, never to stderr. Stdout belongs to
# the agent, one event per line, and a single stray character on it corrupts
# the record. Stderr belongs to the agent too: what is in `stderr.log` is what
# the agent wrote and nothing else. These notes are for whoever is debugging
# the runner, which is not the same audience and not the same artifact.
NOTES=/output/entrypoint.log
# Anything we could not copy out. A non-empty file here is what stops the
# record claiming to be complete when part of it was never collected.
COLLECTION_ERRORS=/output/collection-errors.log
# What the agent says it is, as opposed to what was requested. The runner is
# never told which agent it is running, so it cannot ask: this file is how the
# version reaches the record, and reading it needs no knowledge of any agent.
VERSION=/output/agent-version
# Written only when we never got as far as starting the agent, and holding the
# reason. Preparing the agent is OURS, so its failure is never the agent's --
# the run rules both forbid recording one as the other. Without this
# the runner sees exit 1 and can only read it as the agent failing, which is a
# RESULT: the run ends there, is never tried again, and the record states that
# an agent failed a run it never executed.
NEVER_STARTED=/output/never-started
# Written once the session has been copied out, and never before. A container
# ended from outside first -- a `docker kill`, the runner losing the client it
# read through -- has no mark, and the runner records its session as never
# collected rather than calling a short record complete.
SESSION_COLLECTED=/output/session-collected

say() { printf '%s\n' "$*" >>"$NOTES"; }

# The agent's changes, as one patch against the code it was given. Computed
# here, inside the container, because this is the only place git may safely
# run in a repository the agent could have rewritten: on the runner's host the
# agent's own git configuration would run as the runner.
#
# A throwaway index and object store, so the agent's repository is read and
# never written: its own index and commits do not matter, and the objects the
# add makes go to /tmp rather than into the .git the stored archive keeps. The
# patch is everything in /workspace now against the commit the runner checked
# out, which it wrote to /input where the agent cannot touch it. The index
# starts as that commit, so a tracked file the add skips -- under any
# `node_modules`, which the stored archive also leaves out, or matching
# `.gitignore` -- stays as it was instead of reading as deleted. An empty project has no
# repository, so a throwaway one outside /workspace stands in and the patch is
# against nothing. Binary files are included whole; the agent's diff drivers
# are not used, so the patch holds the bytes and not their rendering.
#
# Written beside the target and moved into place, so a stop part-way leaves no
# patch rather than half of one. A failure goes to the NOTES, never to the
# collection errors: the patch is derived from what the archive already holds,
# so its absence does not make the record incomplete.
record_changes() {
  # Once a stop is asked for, what is left of the grace period is the
  # session's, which is already collected. A patch of a large workspace could
  # outlast it and have the whole record read as cut short.
  if (( stopped )); then
    say 'stopped, so the changes were not recorded as a patch'
    return 0
  fi
  local partial=/output/.changes.diff.partial
  local index=/tmp/argus-changes.index
  local objects=/tmp/argus-changes.objects
  local repository=/tmp/argus-changes.git
  local -a diff=(diff --cached --binary --no-ext-diff --no-textconv)
  local -a add=(add --all -- . ':(exclude,glob)**/node_modules/**')

  if [[ -f /input/base-commit ]]; then
    local base
    base=$(</input/base-commit)
    # The repository's own objects are read through the alternates.
    local -a scratch=(
      GIT_INDEX_FILE="$index"
      GIT_OBJECT_DIRECTORY="$objects"
      GIT_ALTERNATE_OBJECT_DIRECTORIES=/workspace/.git/objects
    )
    mkdir -p "$objects" 2>>"$NOTES" \
      && env "${scratch[@]}" git -C /workspace read-tree "$base" 2>>"$NOTES" \
      && env "${scratch[@]}" git -C /workspace "${add[@]}" 2>>"$NOTES" \
      && env "${scratch[@]}" git -C /workspace "${diff[@]}" "$base" \
        >"$partial" 2>>"$NOTES"
  else
    GIT_DIR=$repository git init --quiet 2>>"$NOTES" \
      && GIT_DIR=$repository GIT_WORK_TREE=/workspace \
        git -C /workspace "${add[@]}" 2>>"$NOTES" \
      && GIT_DIR=$repository GIT_WORK_TREE=/workspace \
        git -C /workspace "${diff[@]}" >"$partial" 2>>"$NOTES"
  fi
  local status=$?
  rm -rf "$index" "$objects" "$repository"

  if (( status == 0 )) && mv "$partial" /output/changes.diff 2>>"$NOTES"; then
    return 0
  fi
  rm -f "$partial"
  say 'could not record the changes as a patch'
  return 0
}

stopped=0
agent_pid=
agent_status=

on_term() {
  stopped=1
  say 'received SIGTERM, ending the agent'
  if [[ -n $agent_pid ]]; then
    kill -TERM "$agent_pid" 2>/dev/null || true
  fi
}
trap on_term TERM INT

# Created before anything can fail. A run that never started the agent has no
# session to copy, and an EMPTY directory is how that is said -- an absent one
# would have the record claim something was lost when nothing ever existed.
# Whether the session was ever copied into it is SESSION_COLLECTED's to say:
# from here on the directory exists either way.
mkdir -p /output/session

# Everything the image needs from the environment, checked before anything
# uses it. Model access we never supplied is OUR failure: the run rules forbid
# reporting it as the agent's, and the product's own table says an unavailable
# model ends the run `could_not_start`.
#
# Nothing pairs an agent's image with a provider -- the catalogue checks only
# that the provider is one we know how to reach -- so a row naming this image
# alongside the wrong provider is a configuration mistake, not an impossible
# state, and it must not be recorded as an agent's failure.
require_environment() {
  local missing= required
  for required in "$@"; do
    if [[ -z ${!required-} ]]; then
      missing="${missing:+${missing}, }${required}"
    fi
  done
  if [[ -n $missing ]]; then
    say "missing from the environment: ${missing}"
    printf '%s\n' "${missing} is not set, so the agent was never started" \
      >>"$NEVER_STARTED"
    exit 1
  fi
}

# The provider whose address the run was handed, for an agent that serves
# more than one: sets `provider` (the catalogue's name for it), `key_variable`
# and `url_variable`. None is a run with no model access, which is ours to
# report rather than the agent's. The order is base/driver/handed-provider.ts's
# too, which asks the persona at the same address.
choose_handed_provider() {
  if [[ -n ${ANTHROPIC_BASE_URL-} ]]; then
    provider=anthropic key_variable=ANTHROPIC_API_KEY url_variable=ANTHROPIC_BASE_URL
  elif [[ -n ${OPENAI_BASE_URL-} ]]; then
    provider=openai key_variable=OPENAI_API_KEY url_variable=OPENAI_BASE_URL
  elif [[ -n ${GOOGLE_GEMINI_BASE_URL-} ]]; then
    provider=google key_variable=GEMINI_API_KEY url_variable=GOOGLE_GEMINI_BASE_URL
  elif [[ -n ${XAI_BASE_URL-} ]]; then
    provider=xai key_variable=XAI_API_KEY url_variable=XAI_BASE_URL
  elif [[ -n ${DEEPSEEK_BASE_URL-} ]]; then
    provider=deepseek key_variable=DEEPSEEK_API_KEY url_variable=DEEPSEEK_BASE_URL
  elif [[ -n ${META_BASE_URL-} ]]; then
    provider=meta key_variable=META_API_KEY url_variable=META_BASE_URL
  else
    say 'missing from the environment: a provider base URL'
    printf '%s\n' \
      'none of ANTHROPIC_BASE_URL, OPENAI_BASE_URL, GOOGLE_GEMINI_BASE_URL, XAI_BASE_URL, DEEPSEEK_BASE_URL or META_BASE_URL is set, so the agent was never started' \
      >>"$NEVER_STARTED"
    exit 1
  fi
  require_environment "$key_variable" "$url_variable"
}

# Whether the gateway will serve this run, asked before the agent is launched.
#
# Model access is a network service now, not a value in the environment. When
# it is unreachable -- a restart, a deploy, a security group -- or will not
# serve this run, the agent is refused on its first call and exits non-zero,
# which the runner can only read as the agent failing. That is a RESULT: the
# run ends there, is never tried again, and the record says an agent failed a
# run it could not make one call in. the run rules both forbid it,
# and it is the same rule the missing-variable check serves.
#
# The token IS sent: the probe asks for this run's own base URL, which the
# gateway answers itself and never forwards, so it cannot spend anything. 200
# means it accepts the token and has an endpoint and a key for this provider;
# 401 means it refuses the token; 502 means it has no endpoint or key. A
# refused token is therefore ours, not the agent's. What the probe cannot see
# is a key the provider itself rejects, which still fails at the agent's own
# request. Only the gateway's address is ever written down, never the URL:
# the token is in it.
probe_gateway() {
  local url=$1
  local gateway="${url%%/r/*}"
  local answered
  if ! answered=$(curl --silent --show-error --max-time 10 \
      --output /tmp/gateway-answer --write-out '%{http_code}' \
      "${url}" 2>>"$NOTES"); then
    say "the credential gateway did not answer at ${gateway}"
    printf '%s\n' \
      "the credential gateway did not answer, so the agent was never started" \
      >>"$NEVER_STARTED"
    exit 1
  fi
  if [[ $answered != 200 ]]; then
    say "the credential gateway answered ${answered} at ${gateway}"
    printf '%s\n' \
      "the credential gateway answered ${answered}: $(</tmp/gateway-answer), so the agent was never started" \
      >>"$NEVER_STARTED"
    exit 1
  fi
}

# Written before the agent starts, so a run that fails immediately still says
# which version failed.
# Its failure goes to the NOTES, never to the collection errors. A line in
# that file means part of the record was never collected, which marks the
# whole record incomplete and keeps the run directory on the host for ever --
# and a version we could not read is none of those things. The agent writes
# its version on stdout; anything it puts on stderr, an update notice or a
# runtime warning, is narration about our own command.
record_version() {
  local binary=$1
  if ! "$binary" --version >"$VERSION" 2>>"$NOTES"; then
    rm -f "$VERSION"
    say "could not read the ${binary} version"
  fi
}

# A stop that arrived during the checks only set a flag, because there was no
# agent yet for the trap to end. Launching now would start an agent after we
# were told to stop, and record a run that never happened.
refuse_if_stopped() {
  if (( stopped )); then
    say 'stopped before the agent started'
    printf '%s\n' 'stopped before the agent started' >>"$NEVER_STARTED"
    exit 143
  fi
}

# trust_run_ca: the run's CA, trusted by every client the agent runs
# (trust-run-ca.sh, which the browser image sources on its own).
source /usr/local/lib/argus-trust-run-ca.sh

# The product's MCP servers, when the run preinstalls them: /input/mcp.json,
# `{ "mcpServers": { <name>: <server> } }`, the same shape Claude Code's
# `--mcp-config` file and Cursor's `~/.cursor/mcp.json` read. Each adapter
# writes them into its own agent's configuration (runtime LLD 7.2).
MCP_CONFIG=/input/mcp.json
# The run's browser, when its workflow names a browser setup: one line, the
# CDP endpoint at the browser container's run address.
BROWSER_ENDPOINT=/input/browser

has_mcp_config() { [[ -f $MCP_CONFIG ]]; }

# The browser's CDP endpoint, or nothing for a run with no browser.
browser_endpoint() {
  [[ -f $BROWSER_ENDPOINT ]] && printf '%s' "$(<"$BROWSER_ENDPOINT")"
}

# Playwright MCP, installed in the base, drives the run's browser over CDP.
readonly PLAYWRIGHT_MCP=playwright-mcp

# `run_mcp_servers <file>`: the run's MCP servers as one `{ mcpServers }`
# JSON file (runtime LLD 7.2): Playwright MCP on the browser's CDP endpoint
# when the run has a browser, and each server in /input/mcp.json, in the
# assignment's shapes (`stdio` with a command, `http` or `sse` with a URL).
# A product server with Playwright MCP's name replaces it. Returns 1 when the
# run has none, so the caller adds nothing; 2 when the file could not be
# written, which is ours.
run_mcp_servers() {
  local target=$1 endpoint run='{}'
  endpoint=$(browser_endpoint)
  if [[ -z $endpoint ]] && ! has_mcp_config; then
    return 1
  fi
  if has_mcp_config; then
    run=$(<"$MCP_CONFIG") || return 2
  fi
  jq -n --arg endpoint "$endpoint" --arg command "$PLAYWRIGHT_MCP" --argjson run "$run" '
    { mcpServers: (
        (if $endpoint == "" then {} else
          { playwright: { type: "stdio", command: $command, args: ["--cdp-endpoint", $endpoint] } }
        end)
        + ($run.mcpServers // {})
    ) }' >"$target" || return 2
}

# The run's MCP servers could not be written. They are ours, so the agent is
# never started without them.
mcp_servers_not_written() {
  say 'could not write the run MCP servers'
  printf '%s\n' \
    'the run MCP servers could not be written, so the agent was never started' \
    >>"$NEVER_STARTED"
  exit 1
}

# `prepare_mcp_servers <file>`: `run_mcp_servers`, ending the run as never
# started when it fails. Returns 0 when the run has servers, now in the file,
# and 1 when it has none.
prepare_mcp_servers() {
  local status=0
  run_mcp_servers "$1" 2>>"$NOTES" || status=$?
  if (( status == 2 )); then
    mcp_servers_not_written
  fi
  return "$status"
}

# `add_mcp_servers <target>`: the run's servers, when it has any, merged into
# an agent's own `{ mcpServers }` file (Claude Code's, Cursor's).
add_mcp_servers() {
  local servers=/tmp/argus-run-mcp.json
  prepare_mcp_servers "$servers" || return 0
  merge_mcp_servers "$servers" "$1" 2>>"$NOTES" || mcp_servers_not_written
}

# `merge_mcp_servers <servers file> <target>`: the servers merged into the
# `mcpServers` of a JSON file of that shape, created when it is not there. A
# server already in the file under the same name is replaced.
merge_mcp_servers() {
  local servers=$1 target=$2
  local partial="${target}.partial"
  mkdir -p "$(dirname "$target")" || return 1
  if [[ -f $target ]]; then
    jq --slurpfile run "$servers" \
      '.mcpServers = ((.mcpServers // {}) + $run[0].mcpServers)' "$target" >"$partial"
  else
    jq '{ mcpServers: .mcpServers }' "$servers" >"$partial"
  fi && mv "$partial" "$target"
}

# `commit_overlay <tar>`: the workflow's overlay files unpacked over
# /workspace and committed as one commit, whose id is printed on stdout
# (runtime LLD 4.1). The runner runs it in a container of the run image, as
# the agent's uid, before the agent's container exists, and writes the commit
# to /input/base-commit: `changes.diff` then holds only what the agent
# changed, not the overlay. Git runs here, on code the agent has not touched
# yet, never on the runner's host.
#
# A project with no repository gets one, so the commit has somewhere to go.
# The files are unpacked as this uid, whatever owner the tar recorded. The
# identity is given on the command line and written nowhere: the agent's own
# git configuration stays what the prepared image gave it. The repository's
# own commit hooks never run: the commit is ours, not the project's.
commit_overlay() {
  local tar=$1
  # Only regular files and directories, each at a relative path with no `..`:
  # a link, an absolute path or a `..` could write outside /workspace -- a
  # link to /output, the run's own folder on the host, and the next member
  # written through it. Checked before anything is unpacked, with Python's
  # own tar reader; each refused member is named on stderr, and the overlay
  # is refused whole, by exit 3.
  python3 -I - "$tar" <<'PY' || return $?
import sys, tarfile
refused = []
with tarfile.open(sys.argv[1]) as overlay:
    for member in overlay:
        name = member.name
        if member.issym() or member.islnk():
            refused.append(f"{name}: a link")
        elif not (member.isfile() or member.isdir()):
            refused.append(f"{name}: not a file or a directory")
        elif name.startswith("/") or ".." in name.split("/"):
            refused.append(f"{name}: a path outside the project")
for line in refused:
    print(line, file=sys.stderr)
sys.exit(3 if refused else 0)
PY
  cd /workspace || return 1
  if [[ ! -d .git ]]; then
    git init --quiet || return 1
  fi
  # An existing directory keeps its owner, mode and times: /workspace and the
  # folders above it belong to the runner's host, not this uid, which may
  # change neither, and a tar's `./` entry would otherwise try.
  tar --extract --no-same-owner --no-overwrite-dir --file "$tar" || return 1
  git add --all || return 1
  # No hook runs: `--no-verify` alone still runs prepare-commit-msg and
  # post-commit, and a prepared repository may name its own hooks path.
  # Nothing signs it, whatever the prepared home configures. An overlay
  # that changes nothing is still its commit, so the base is always the
  # overlay's.
  git -c user.name=Agentrail -c user.email=noreply@agentrail.co \
    -c core.hooksPath=/dev/null -c commit.gpgsign=false \
    commit --quiet --no-verify --allow-empty \
    --message 'The workflow overlay' || return 1
  git rev-parse HEAD
}

# The agent, through its image's driver: `run_agent <agent> <command...>`
# starts `/usr/local/lib/argus/<agent>/driver/main.ts`, which starts the
# command and keeps the agent in one live session. It hands the agent
# `/input/prompt` as its first message -- never in argv, which has a size
# limit and shows in a process listing -- relays every line the agent prints
# to stdout unchanged, and when the agent asks something, asks the run's
# persona and puts the reply into the same session. Its exit status is the
# agent's; a SIGTERM sent to it reaches the agent, and it exits once the agent
# has gone.
#
# The run's CA is trusted first, in this shell, so the driver and the agent
# inherit it. A CA that could not be trusted is our step failing: every
# decrypted connection the agent made would fail its handshake.
run_agent() {
  local agent=$1
  shift
  if ! trust_run_ca 2>>"$NOTES"; then
    say "could not trust the run's CA"
    printf '%s\n' "the run's CA could not be trusted, so the agent was never started" \
      >>"$NEVER_STARTED"
    exit 1
  fi
  node "/usr/local/lib/argus/${agent}/driver/main.ts" "$@" </dev/null &
  agent_pid=$!

  wait "${agent_pid}"
  agent_status=$?

  # A trapped signal makes `wait` return before the agent has actually gone.
  # Collecting at that moment would copy a half-written session, so wait for
  # the real exit.
  while kill -0 "${agent_pid}" 2>/dev/null; do
    wait "${agent_pid}"
    agent_status=$?
  done
}

mark_session_collected() { : >"$SESSION_COLLECTED"; }

exit_as_agent() {
  say "agent exited ${agent_status}"
  # We were stopped from outside, so the agent did not finish by itself and
  # this must not look like a clean exit.
  if (( stopped )); then
    exit 143
  fi
  exit "${agent_status}"
}
