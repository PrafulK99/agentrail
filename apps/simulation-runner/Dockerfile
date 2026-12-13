# The self-hosted simulation runner (Compose profile `simulations`). Build from the repository root:
#   docker build -f apps/simulation-runner/Dockerfile .
# From a workspace that contains this repository at agentrail/, use its
# root as the context and pass --build-arg AGENTRAIL_SOURCE=agentrail
# with -f agentrail/apps/simulation-runner/Dockerfile.
#
# Core packages only: it runs the Core entry point, dist/index.js, which
# stores records on the filesystem.
ARG AGENTRAIL_NODE_BASE=node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
ARG DOCKER_CLI_IMAGE=docker:27.5.1-cli@sha256:851f91d241214e7c6db86513b270d58776379aacc5eb9c4a87e5b47115e3065c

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
COPY ${AGENTRAIL_SOURCE}/packages/blob-storage ${AGENTRAIL_SOURCE}/packages/blob-storage
COPY ${AGENTRAIL_SOURCE}/packages/simulation-tokens ${AGENTRAIL_SOURCE}/packages/simulation-tokens
COPY ${AGENTRAIL_SOURCE}/packages/telemetry ${AGENTRAIL_SOURCE}/packages/telemetry
COPY ${AGENTRAIL_SOURCE}/apps/simulation-runner ${AGENTRAIL_SOURCE}/apps/simulation-runner
# The API's packager copies the frozen production graph; it sits beside the
# runner so it resolves zod from the runner's own dependencies.
COPY ${AGENTRAIL_SOURCE}/apps/api/scripts/package-runtime.mts ${AGENTRAIL_SOURCE}/apps/simulation-runner/package-runtime.mts
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --filter @agentrail/simulation-runner... \
    && pnpm --filter @agentrail/simulation-runner build \
    && node ${AGENTRAIL_SOURCE}/apps/simulation-runner/package-runtime.mts ${AGENTRAIL_SOURCE}/apps/simulation-runner /runtime

FROM ${AGENTRAIL_NODE_BASE} AS tools
# The runner prepares repositories with git and starts each run's containers
# with the Docker CLI, against the host daemon whose socket Compose mounts.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates git util-linux \
    && rm -rf /var/lib/apt/lists/*

FROM tools
ARG AGENTRAIL_SOURCE=.
COPY ${AGENTRAIL_SOURCE}/LICENSE ${AGENTRAIL_SOURCE}/NOTICE /opt/agentrail/
COPY ${AGENTRAIL_SOURCE}/LICENSES/ /opt/agentrail/LICENSES/
ARG GIT_COMMIT_SHA=""
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
LABEL org.opencontainers.image.title="Agentrail simulation runner (self-hosted)"
ENV NODE_ENV=production
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build --chown=0:0 /runtime /opt/agentrail/simulation-runner
RUN chmod -R a-w /opt/agentrail
WORKDIR /opt/agentrail/simulation-runner
# Non-root by default, also when started outside Compose: the API's uid,
# which owns the shared blob volume the runner writes records into.
USER 1001:1001
CMD ["node","--enable-source-maps","dist/index.js"]
