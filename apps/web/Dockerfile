# The self-hosted Core web image. Build from the repository root:
#   docker build -f apps/web/Dockerfile .
# From a workspace that contains this repository at agentrail/, use its
# root as the context and pass --build-arg AGENTRAIL_SOURCE=agentrail
# with -f agentrail/apps/web/Dockerfile.
ARG ARGUS_NODE_BASE=node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
FROM ${ARGUS_NODE_BASE} AS build
RUN npm install --global --ignore-scripts pnpm@11.20.0
WORKDIR /workspace
ARG AGENTRAIL_SOURCE=.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY ${AGENTRAIL_SOURCE}/packages/config ${AGENTRAIL_SOURCE}/packages/config
COPY ${AGENTRAIL_SOURCE}/packages/readiness-contracts ${AGENTRAIL_SOURCE}/packages/readiness-contracts
COPY ${AGENTRAIL_SOURCE}/packages/contracts ${AGENTRAIL_SOURCE}/packages/contracts
COPY ${AGENTRAIL_SOURCE}/packages/ui ${AGENTRAIL_SOURCE}/packages/ui
COPY ${AGENTRAIL_SOURCE}/packages/web-auth ${AGENTRAIL_SOURCE}/packages/web-auth
COPY ${AGENTRAIL_SOURCE}/LICENSE ${AGENTRAIL_SOURCE}/LICENSE
COPY ${AGENTRAIL_SOURCE}/apps/web ${AGENTRAIL_SOURCE}/apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --filter @agentrail/web... \
    && pnpm --filter @agentrail/readiness-contracts build \
    && pnpm --filter @agentrail/contracts build \
    && AGENTRAIL_WORKSPACE_ROOT=/workspace pnpm --filter @agentrail/web build

FROM ${ARGUS_NODE_BASE}
ARG AGENTRAIL_SOURCE=.
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=1001:1001 /workspace/${AGENTRAIL_SOURCE}/apps/web/.next/standalone ./
COPY --from=build --chown=1001:1001 /workspace/${AGENTRAIL_SOURCE}/apps/web/.next/static ./${AGENTRAIL_SOURCE}/apps/web/.next/static
COPY --from=build --chown=1001:1001 /workspace/${AGENTRAIL_SOURCE}/apps/web/public ./${AGENTRAIL_SOURCE}/apps/web/public
COPY ${AGENTRAIL_SOURCE}/LICENSE ${AGENTRAIL_SOURCE}/NOTICE /app/
COPY ${AGENTRAIL_SOURCE}/LICENSES/ /app/LICENSES/
USER 1001:1001
EXPOSE 3000
WORKDIR /app/${AGENTRAIL_SOURCE}/apps/web
CMD ["node", "server.js"]
