# The self-hosted Core API image. Build from the repository root:
#   docker build -f apps/api/Dockerfile .
# From a workspace that contains this repository at agentrail/, use its
# root as the context and pass --build-arg AGENTRAIL_SOURCE=agentrail
# with -f agentrail/apps/api/Dockerfile.
#
# Dockerfile.dockerignore admits only Core packages. Zero Cloud
# packages and zero AWS, Vercel, Sentry, ClickHouse, or
# WorkOS dependencies reach this image.
#
# One image, two entry points: the default command serves the API; the
# Compose `migrate` service runs
# `node /opt/agentrail/migrate/migration-dist/src/cli/migrate.js`.
ARG AGENTRAIL_NODE_BASE=node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
ARG DOCKER_CLI_IMAGE=docker:27.5.1-cli@sha256:851f91d241214e7c6db86513b270d58776379aacc5eb9c4a87e5b47115e3065c

# Local agent journeys (AGENT_JOURNEYS_DOCKER_IMAGE) start their sandboxes
# with the Docker CLI; the default Compose stack mounts no Docker socket.
FROM ${DOCKER_CLI_IMAGE} AS docker-cli

FROM ${AGENTRAIL_NODE_BASE} AS build
RUN npm install --global --ignore-scripts pnpm@11.20.0
WORKDIR /workspace
ARG AGENTRAIL_SOURCE=.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY ${AGENTRAIL_SOURCE}/packages/config ${AGENTRAIL_SOURCE}/packages/config
COPY ${AGENTRAIL_SOURCE}/packages/readiness-contracts ${AGENTRAIL_SOURCE}/packages/readiness-contracts
COPY ${AGENTRAIL_SOURCE}/packages/contracts ${AGENTRAIL_SOURCE}/packages/contracts
COPY ${AGENTRAIL_SOURCE}/packages/agent-readiness ${AGENTRAIL_SOURCE}/packages/agent-readiness
COPY ${AGENTRAIL_SOURCE}/packages/readiness-probe ${AGENTRAIL_SOURCE}/packages/readiness-probe
COPY ${AGENTRAIL_SOURCE}/packages/agent-views ${AGENTRAIL_SOURCE}/packages/agent-views
COPY ${AGENTRAIL_SOURCE}/packages/db ${AGENTRAIL_SOURCE}/packages/db
COPY ${AGENTRAIL_SOURCE}/packages/blob-storage ${AGENTRAIL_SOURCE}/packages/blob-storage
COPY ${AGENTRAIL_SOURCE}/packages/simulation-tokens ${AGENTRAIL_SOURCE}/packages/simulation-tokens
COPY ${AGENTRAIL_SOURCE}/packages/agent-identity ${AGENTRAIL_SOURCE}/packages/agent-identity
COPY ${AGENTRAIL_SOURCE}/packages/capture-schema ${AGENTRAIL_SOURCE}/packages/capture-schema
COPY ${AGENTRAIL_SOURCE}/packages/journey-linker ${AGENTRAIL_SOURCE}/packages/journey-linker
COPY ${AGENTRAIL_SOURCE}/packages/telemetry ${AGENTRAIL_SOURCE}/packages/telemetry
COPY ${AGENTRAIL_SOURCE}/packages/db-testing/package.json ${AGENTRAIL_SOURCE}/packages/db-testing/
COPY ${AGENTRAIL_SOURCE}/apps/api ${AGENTRAIL_SOURCE}/apps/api
# `build` builds the API's workspace dependencies first (its
# build:dependencies script). build:migrations compiles the migrator and the
# migrations under one rootDir, so it resolves `../migrations` at runtime.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --filter @agentrail/api... \
    && pnpm --filter @agentrail/api build \
    && pnpm --filter @agentrail/db build:migrations \
    && test -f ${AGENTRAIL_SOURCE}/packages/db/migration-dist/src/cli/migrate.js \
    && node ${AGENTRAIL_SOURCE}/apps/api/scripts/download-ip-locations.mts \
    && node ${AGENTRAIL_SOURCE}/apps/api/scripts/package-runtime.mts ${AGENTRAIL_SOURCE}/apps/api /runtime/api \
    && node ${AGENTRAIL_SOURCE}/apps/api/scripts/package-runtime.mts ${AGENTRAIL_SOURCE}/packages/db /runtime/migrate \
    && cp -R ${AGENTRAIL_SOURCE}/packages/db/migration-dist /runtime/migrate/migration-dist \
    && vendor="$(find /runtime \( -type d -o -type l \) \( \
         -path '*/node_modules/@aws-sdk' -o -path '*/node_modules/@sentry' -o -path '*/node_modules/@clickhouse' \
         -o -path '*/node_modules/@workos-inc' -o -path '*/node_modules/@vercel' -o -path '*/node_modules/@agentrail/cloud-*' \))" \
    && if [ -n "$vendor" ]; then printf 'Cloud vendor SDK in the self-hosted image:\n%s\n' "$vendor" >&2; exit 1; fi

# Only the frozen production graph; build tools stay in the build stage.
FROM ${AGENTRAIL_NODE_BASE}
ARG AGENTRAIL_SOURCE=.
ARG GIT_COMMIT_SHA=""
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
LABEL org.opencontainers.image.title="Agentrail Core API (self-hosted)"
ENV NODE_ENV=production
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build --chown=0:0 /runtime/api /opt/agentrail/api
COPY --from=build --chown=0:0 /runtime/migrate /opt/agentrail/migrate
COPY ${AGENTRAIL_SOURCE}/LICENSE ${AGENTRAIL_SOURCE}/NOTICE /opt/agentrail/
COPY ${AGENTRAIL_SOURCE}/apps/api/LICENSE-semaphore.txt /opt/agentrail/
COPY ${AGENTRAIL_SOURCE}/LICENSES/ /opt/agentrail/LICENSES/
# The code is read-only to the process. The blob directory is created owned
# by the runtime user so a fresh named volume mounted there inherits it.
RUN chmod -R a-w /opt/agentrail \
    && install -d -o 1001 -g 1001 -m 0750 /var/lib/agentrail/blobs
USER 1001:1001
WORKDIR /opt/agentrail/api
ENV HOST=0.0.0.0 PORT=3001
EXPOSE 3001
CMD ["node","--enable-source-maps","--import","./dist/instrument.js","dist/server.js"]
