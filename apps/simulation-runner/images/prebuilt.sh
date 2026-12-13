#!/usr/bin/env bash
# Prints a reference to the run base, or the browser image built on it, made
# from this checkout's files for this daemon's architecture. Each is built
# only when GitHub's registry has none for those files yet, and pulled
# otherwise.
#
# Building either fetches from Ubuntu's archive, Go's and Rust's release
# servers, npm and PyPI, and on 2026-11-21 Ubuntu's ARM archive answered 502
# to 32 of 57 image test jobs. Most changes leave both directories alone, so
# their images are fetched from one registry instead of rebuilt from those.
#
# Usage: prebuilt.sh base|browser
#
#   ghcr.io/agentrail-co/argus-run-<name>:<key>-<arch>
#
# <key> is a hash of every file the image is built from: images/base/ for
# the base, plus images/browser/ for the browser. Both include this script
# and the shared JSONL source and package manifest copied into the base. A changed file, an added one or a changed executable bit is
# a new key, so a stale image is never reused for new files. <arch> is the daemon's, `amd64` or
# `arm64`: CI runs on ARM and the runners on x86.
#
# A registry that has no such image, or will not let this machine read it --
# a developer's, which is not logged in to it -- means a build here. With
# AGENTRAIL_PREBUILT_PUSH=true, which only code already on main sets (Backend
# checks' publishing job, Deploy, Refresh agent images), the build is pushed,
# so the next job pulls it. Any other registry failure stops the
# script. With AGENTRAIL_PREBUILT_FRESH=true, which the nightly run and Refresh
# agent images set, it builds from upstream with no cache whatever the
# registry holds: the key covers our files, not Ubuntu's packages or the
# toolchains' releases, so this is where a change in those shows. Build the
# base fresh before the browser: the browser goes on the local base. All output but the reference goes
# to stderr.
set -euo pipefail

if [[ $# -ne 1 || ($1 != base && $1 != browser) ]]; then
  echo "usage: $0 base|browser" >&2
  exit 2
fi
name=$1
images=$(cd "$(dirname "$0")" && pwd)

# Each file's mode, content hash and path, one line each in a fixed order,
# hashed. Git's hash, so a file reads the same on every machine.
key() {
  (
    cd "$images"
    find "$@" -type f | LC_ALL=C sort | while IFS= read -r file; do
      mode=644
      [[ -x $file ]] && mode=755
      # Assigned first: a failure inside printf's own arguments would not
      # stop the script, and the file would drop out of the key.
      hash=$(git hash-object "$file")
      printf '%s %s %s\n' "$mode" "$hash" "$file"
    done
  ) | git hash-object --stdin
}

# This script is in both: how an image is built is one of its inputs.
contracts=../../../packages/contracts
case $name in
  base) key=$(key prebuilt.sh base "$contracts/src/json-lines.ts" "$contracts/package.json") ;;
  browser) key=$(key prebuilt.sh base browser "$contracts/src/json-lines.ts" "$contracts/package.json") ;;
esac
arch=$(docker version --format '{{.Server.Arch}}')
ref="ghcr.io/agentrail-co/argus-run-${name}:${key}-${arch}"

fresh=()
if [[ -z "${AGENTRAIL_PREBUILT_FRESH+x}" && -n "${ARGUS_PREBUILT_FRESH+x}" ]]; then export AGENTRAIL_PREBUILT_FRESH="$ARGUS_PREBUILT_FRESH"; fi
if [[ -z "${AGENTRAIL_PREBUILT_PUSH+x}" && -n "${ARGUS_PREBUILT_PUSH+x}" ]]; then export AGENTRAIL_PREBUILT_PUSH="$ARGUS_PREBUILT_PUSH"; fi

if [[ ${AGENTRAIL_PREBUILT_FRESH:-} == true ]]; then
  fresh=(--no-cache)
else
  if docker image inspect "$ref" >/dev/null 2>&1; then
    echo "$ref"
    exit 0
  fi
  if pulled=$(docker pull --quiet "$ref" 2>&1); then
    echo "$ref"
    exit 0
  fi
  case $pulled in
    *'manifest unknown'* | *'not found'* | *denied* | *unauthorized*)
      echo "No ${ref} to pull (${pulled}); building it" >&2
      ;;
    *)
      echo "$pulled" >&2
      exit 1
      ;;
  esac
fi

case $name in
  base)
    docker build --pull ${fresh[@]+"${fresh[@]}"} --tag "$ref" \
      --build-context "contracts=$images/$contracts" "$images/base" >&2
    ;;
  browser)
    # Not fresh itself: a fresh browser goes on the base just built fresh,
    # which is local by then, so build that first.
    base=$(AGENTRAIL_PREBUILT_FRESH='' "$0" base)
    docker build ${fresh[@]+"${fresh[@]}"} --build-arg "BASE_IMAGE=${base}" \
      --tag "$ref" "$images/browser" >&2
    ;;
esac
if [[ ${AGENTRAIL_PREBUILT_PUSH:-} == true ]]; then
  docker push --quiet "$ref" >&2
fi
echo "$ref"
