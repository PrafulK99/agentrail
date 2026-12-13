# The self-hosted credential gateway (Compose profile `simulations`). Build from the repository root:
#   docker build -f apps/credential-gateway/Dockerfile .
# From a workspace that contains this repository at agentrail/, use its
# root as the context and pass --build-arg AGENTRAIL_SOURCE=agentrail
# with -f agentrail/apps/credential-gateway/Dockerfile.
#
# Core packages only: it runs the Core entry point, dist/index.js, with no
# Sentry instrumentation.
ARG AGENTRAIL_NODE_BASE=node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df

FROM ${AGENTRAIL_NODE_BASE} AS build
RUN npm install --global --ignore-scripts pnpm@11.20.0
WORKDIR /workspace
ARG AGENTRAIL_SOURCE=.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY ${AGENTRAIL_SOURCE}/packages/config ${AGENTRAIL_SOURCE}/packages/config
COPY ${AGENTRAIL_SOURCE}/packages/simulation-tokens ${AGENTRAIL_SOURCE}/packages/simulation-tokens
COPY ${AGENTRAIL_SOURCE}/packages/telemetry ${AGENTRAIL_SOURCE}/packages/telemetry
COPY ${AGENTRAIL_SOURCE}/apps/credential-gateway ${AGENTRAIL_SOURCE}/apps/credential-gateway
# The API's packager copies the frozen production graph; it sits beside the
# gateway so it resolves zod from the gateway's own dependencies.
COPY ${AGENTRAIL_SOURCE}/apps/api/scripts/package-runtime.mts ${AGENTRAIL_SOURCE}/apps/credential-gateway/package-runtime.mts
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --filter @agentrail/credential-gateway... \
    && pnpm --filter @agentrail/credential-gateway build \
    && node ${AGENTRAIL_SOURCE}/apps/credential-gateway/package-runtime.mts ${AGENTRAIL_SOURCE}/apps/credential-gateway /runtime

FROM ${AGENTRAIL_NODE_BASE}
ARG AGENTRAIL_SOURCE=.
COPY ${AGENTRAIL_SOURCE}/LICENSE ${AGENTRAIL_SOURCE}/NOTICE /opt/agentrail/
COPY ${AGENTRAIL_SOURCE}/LICENSES/ /opt/agentrail/LICENSES/
ARG GIT_COMMIT_SHA=""
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
LABEL org.opencontainers.image.title="Agentrail credential gateway (self-hosted)"
ENV NODE_ENV=production
COPY --from=build --chown=0:0 /runtime /opt/agentrail/credential-gateway
RUN chmod -R a-w /opt/agentrail
USER 1001:1001
WORKDIR /opt/agentrail/credential-gateway
ENV AGENTRAIL_GATEWAY_HOST=0.0.0.0 AGENTRAIL_GATEWAY_PORT=3002
EXPOSE 3002
CMD ["node","--enable-source-maps","dist/index.js"]
