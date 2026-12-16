#!/usr/bin/env bash
# Builds every run image: the shared base once, then each other directory on
# top of it. Those are the agents, and `browser`, the image of every run's
# browser container (runtime LLD 6), which is not an agent: the deploy gives
# its digest to the runner instead of the catalogue. An agent is any directory
# here other than `base`, `browser` and `discovery`, so adding one needs no
# change to this script or to the workflows that call it. `discovery` is the
# brand discovery image, built last on the browser's; the image workflows push
# it to Vercel's registry.
#
# Usage: build.sh [--push] [--no-cache] [--only <name>,...] <prefix> <tag>
#
#   <prefix>/run-base:<tag>      the base
#   <prefix>/run-<name>:<tag>    each agent's image, and the browser's
#
# The base and the browser are always prebuilt.sh's: pulled from GitHub's
# registry when it has them for these files, built otherwise. To build them
# from upstream, run prebuilt.sh with AGENTRAIL_PREBUILT_FRESH=true first, as the
# nightly image run and Refresh agent images do. --no-cache builds every
# other image here with no cache, so each agent's CLI is the current one.
# Agent selections also build do-nothing for CLI install probes.
# A browser-only or discovery-only build needs no probe image.
#
# With --push, the base is pushed under its tag and each other image is
# pushed, and one line per image is printed on stdout:
# `<name> <repository> <digest>`, the digest being the one the registry
# returned, which is what the catalogue records for an agent and the runner's
# deploy settings hold for the browser. Everything else goes to
# stderr. It never moves `current`, the tag runners build prepared
# repository images FROM: Deploy and Refresh agent images roll a new base
# out only once the images built on it are recorded.
#
# Uses Docker's own image store: an agent image is built FROM the base just
# built here, which a buildx builder running in its own container cannot see.
set -euo pipefail

push=false
cache=()
only=''
while [[ $# -gt 0 && $1 == --* ]]; do
  case $1 in
    --push) push=true ;;
    # Refresh agent images': the agents are not pinned, and a cached layer
    # would keep last week's version.
    --no-cache) cache=(--no-cache) ;;
    --only) only=",$2,"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
if [[ $# -ne 2 ]]; then
  echo "usage: $0 [--push] [--no-cache] [--only <name>,...] <prefix> <tag>" >&2
  exit 2
fi
prefix=$1
tag=$2
images=$(cd "$(dirname "$0")" && pwd)

# Whether --only names this directory; every one does without it.
wanted() {
  [[ -z $only || $only == *",$1,"* ]]
}

if [[ -n $only ]]; then
  for directory in "$images"/*/; do
    agent=$(basename "$directory")
    [[ $agent == base || $agent == browser || $agent == discovery ]] && continue
    if wanted "$agent"; then
      only+="do-nothing,"
      break
    fi
  done
fi

base="${prefix}/run-base:${tag}"
# Assigned first: a failure inside the command's own arguments would not stop
# the script.
prebuilt=$("$images/prebuilt.sh" base)
docker tag "$prebuilt" "$base"
if [[ $push == true ]]; then
  docker push "$base" >&2
fi

for directory in "$images"/*/; do
  agent=$(basename "$directory")
  [[ $agent == base || $agent == discovery ]] && continue
  wanted "$agent" || continue
  repository="${prefix}/run-${agent}"
  if [[ $agent == browser ]]; then
    prebuilt=$("$images/prebuilt.sh" browser)
    docker tag "$prebuilt" "${repository}:${tag}"
  else
    docker build ${cache[@]+"${cache[@]}"} --build-arg "BASE_IMAGE=${base}" \
      --tag "${repository}:${tag}" "$directory" >&2
  fi
  if [[ $push == true ]]; then
    docker push "${repository}:${tag}" >&2
    digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' \
      "${repository}:${tag}" | grep "^${repository}@" | cut -d@ -f2)
    echo "${agent} ${repository} ${digest}"
  fi
done

# The brand discovery image (discovery/Dockerfile), last, on the browser's
# image built above. Built here so a change that breaks it stops this build;
# pushed by the image workflows to Vercel's own registry, never here: it is
# neither an agent nor a runner's image, so nothing it prints joins the list
# above. Its four outside sources come through named build contexts: the
# runner's `src/record`, and `@agentrail/simulation-tokens`,
# `@agentrail/readiness-contracts` and `@agentrail/contracts`, each built here first
# so every caller of this script has its `dist/`.
if wanted discovery; then
  # Built on the browser's image, which a run of --only that leaves the browser
  # out has not tagged; tagged here, and neither pushed nor printed.
  browser="${prefix}/run-browser:${tag}"
  if ! docker image inspect "$browser" >/dev/null 2>&1; then
    prebuilt=$("$images/prebuilt.sh" browser)
    docker tag "$prebuilt" "$browser"
  fi
  packages="${images}/../../../packages"
  tokens="${packages}/simulation-tokens"
  readiness_contracts="${packages}/readiness-contracts"
  contracts="${packages}/contracts"
  pnpm --dir "$tokens" run build >&2
  pnpm --dir "$readiness_contracts" run build >&2
  pnpm --dir "$contracts" run build >&2
  docker build ${cache[@]+"${cache[@]}"} \
    --build-arg "BROWSER_IMAGE=${browser}" \
    --build-context "record=${images}/../src/record" \
    --build-context "simulation-tokens=${tokens}" \
    --build-context "readiness-contracts=${readiness_contracts}" \
    --build-context "contracts=${contracts}" \
    --tag "${prefix}/run-discovery:${tag}" "$images/discovery" >&2
fi
