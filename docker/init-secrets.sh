#!/bin/sh
# Writes this installation's secrets into the `secrets_data` volume
# (docker-compose.yml, service `init-secrets`). Each secret is
# generated only when it is missing, so a restart or an upgrade keeps every
# existing value, and a secret a later release adds is generated on its first
# start. Nothing is printed but key names.
#
#   /secrets/master/<KEY>   the canonical value of each secret, one per file,
#                           root-only. No service mounts this directory.
#   /secrets/<service>/env  the env file one service reads, rewritten from
#                           the master values on every start. Each service
#                           mounts only its own directory (volume `subpath`),
#                           so it sees only the secrets it uses.
#
# Every file is written to a temporary name beside its target, given its
# owner and mode, and renamed into place, so a crash never leaves a partial
# file where a service reads one. A generated value is checked for its exact
# length and alphabet before it is kept; a kept value that fails the same
# check stops the script, because replacing it would lock the database out.
set -eu
umask 077

# The unprivileged runtime group of the api, migrate, inngest, web, gateway
# and runner containers.
RUNTIME_GROUP=1001
MASTER=/secrets/master

# 32 random bytes as 64 lowercase hex characters. `-v`: never collapse a
# repeated line into `*`.
hex32() { od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n'; }
# 32 random bytes as 44 base64 characters, the last of them `=`.
base64_32() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

# valid KIND VALUE: VALUE has exactly the shape KIND's generator produces.
valid() {
  case $1 in
    hex32)
      [ "${#2}" -eq 64 ] || return 1
      case $2 in *[!0-9a-f]*) return 1 ;; esac
      ;;
    base64_32)
      [ "${#2}" -eq 44 ] || return 1
      case $2 in *=) ;; *) return 1 ;; esac
      case ${2%=} in *[!A-Za-z0-9+/]*) return 1 ;; esac
      ;;
    *)
      echo "init-secrets: unknown secret kind $1" >&2
      exit 1
      ;;
  esac
}

# write_atomic PATH OWNER MODE CONTENT: CONTENT and a newline, renamed into
# place once it has its owner and mode.
write_atomic() {
  tmp="$1.tmp"
  rm -f "$tmp"
  printf '%s\n' "$4" >"$tmp"
  chown "$2" "$tmp"
  chmod "$3" "$tmp"
  mv -f "$tmp" "$1"
}

# secret KEY KIND: sets the shell variable KEY to the master value of KEY,
# generating and storing it first if it is missing.
secret() {
  file="$MASTER/$1"
  if [ -e "$file" ]; then
    value=$(cat "$file")
    if ! valid "$2" "$value"; then
      echo "init-secrets: ${file} is not a valid $2 value; refusing to replace it" >&2
      exit 1
    fi
    echo "init-secrets: kept $1"
  else
    value=$("$2")
    if ! valid "$2" "$value"; then
      echo "init-secrets: the $2 generator returned an invalid value for $1" >&2
      exit 1
    fi
    write_atomic "$file" 0:0 0600 "$value"
    echo "init-secrets: generated $1"
  fi
  eval "$1=\$value"
}

# env_file SERVICE OWNER DIR_MODE LINE...: /secrets/SERVICE/env holds exactly
# LINE..., one per line. A 0700 directory (postgres, redis: their entrypoints
# read it as root) gets a 0600 file; a 0750 one, readable by the runtime
# group, gets a 0640 file.
env_file() {
  service=$1 owner=$2 dir_mode=$3
  shift 3
  dir="/secrets/$service"
  mkdir -p "$dir"
  chown "$owner" "$dir"
  chmod "$dir_mode" "$dir"
  if [ "$dir_mode" = 0700 ]; then file_mode=0600; else file_mode=0640; fi
  write_atomic "$dir/env" "$owner" "$file_mode" "$(printf '%s\n' "$@")"
  echo "init-secrets: wrote ${service}/env"
}

mkdir -p "$MASTER"
chown 0:0 /secrets "$MASTER"
chmod 0755 /secrets
chmod 0700 "$MASTER"

secret POSTGRES_PASSWORD hex32
secret REDIS_PASSWORD hex32
secret SESSION_SECRET hex32
# 32 bytes, base64: the API refuses any other length.
secret INTEGRATION_TOKEN_KEY base64_32
secret INNGEST_EVENT_KEY hex32
# The Inngest server accepts only an even-length hex signing key.
secret INNGEST_SIGNING_KEY hex32
secret SIMULATION_RUN_TOKEN_SECRET hex32
secret SIMULATION_RUNNER_SECRET hex32
secret READINESS_WORKER_SECRET hex32
# Its own secret, so a leak from the internet-facing web container does not
# expose the API's sign-in keys.
secret WEB_SESSION_SECRET hex32

DATABASE="postgres://agentrail:${POSTGRES_PASSWORD}@postgres:5432"

env_file postgres 0:0 0700 \
  "POSTGRES_PASSWORD=${POSTGRES_PASSWORD}"
env_file redis 0:0 0700 \
  "REDIS_PASSWORD=${REDIS_PASSWORD}"
env_file migrate "0:${RUNTIME_GROUP}" 0750 \
  "DATABASE_URL=${DATABASE}/agentrail"
env_file inngest "0:${RUNTIME_GROUP}" 0750 \
  "INNGEST_POSTGRES_URI=${DATABASE}/inngest" \
  "INNGEST_REDIS_URI=redis://:${REDIS_PASSWORD}@redis:6379" \
  "INNGEST_EVENT_KEY=${INNGEST_EVENT_KEY}" \
  "INNGEST_SIGNING_KEY=${INNGEST_SIGNING_KEY}"
env_file api "0:${RUNTIME_GROUP}" 0750 \
  "DATABASE_URL=${DATABASE}/agentrail" \
  "SESSION_SECRET=${SESSION_SECRET}" \
  "INTEGRATION_TOKEN_KEY=${INTEGRATION_TOKEN_KEY}" \
  "INNGEST_EVENT_KEY=${INNGEST_EVENT_KEY}" \
  "INNGEST_SIGNING_KEY=${INNGEST_SIGNING_KEY}" \
  "SIMULATION_RUN_TOKEN_SECRET=${SIMULATION_RUN_TOKEN_SECRET}" \
  "SIMULATION_RUNNER_SECRET=${SIMULATION_RUNNER_SECRET}" \
  "READINESS_WORKER_SECRET=${READINESS_WORKER_SECRET}"
env_file web "0:${RUNTIME_GROUP}" 0750 \
  "SESSION_SECRET=${WEB_SESSION_SECRET}"
env_file gateway "0:${RUNTIME_GROUP}" 0750 \
  "AGENTRAIL_RUN_TOKEN_SECRET=${SIMULATION_RUN_TOKEN_SECRET}"
env_file runner "0:${RUNTIME_GROUP}" 0750 \
  "AGENTRAIL_RUNNER_SECRET=${SIMULATION_RUNNER_SECRET}" \
  "AGENTRAIL_RUN_TOKEN_SECRET=${SIMULATION_RUN_TOKEN_SECRET}"

echo 'init-secrets: done'
