#!/bin/sh
# Read the registry references printed by images/build.sh --push. Each
# registration replaces that agent's complete model list in one transaction.
set -eu
registered=false
while read -r agent image digest || [ -n "$agent" ]; do
  case "$agent" in
    browser|'') continue ;;
  esac
  set -- register --agent "$agent" --image "$image" --digest "$digest"
  while IFS= read -r model || [ -n "$model" ]; do
    if [ -n "$model" ]; then set -- "$@" --model "$model"; fi
  done < "/images/$agent/models"
  node dist/cli/simulation-catalogue.js "$@"
  registered=true
done < /simulation-images
if [ "$registered" = false ]; then
  echo 'No agent images. Save images/build.sh --push output in .env.simulation-images.' >&2
  exit 1
fi
