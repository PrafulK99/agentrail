# Build from the public repository root with -f packages/db/Dockerfile .
ARG AGENTRAIL_NODE_BASE=node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df

FROM ${AGENTRAIL_NODE_BASE} AS manifests
WORKDIR /workspace
RUN npm install --global --ignore-scripts pnpm@11.20.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/db-testing/package.json packages/db-testing/

FROM manifests AS build
RUN pnpm install --frozen-lockfile --filter @agentrail/db...
COPY packages/config packages/config
COPY packages/db packages/db
# Keep the CLI and the migrations under the same compilation root.
RUN pnpm --filter @agentrail/db build:migrations \
    && test -f packages/db/migration-dist/src/cli/migrate.js \
    && test -n "$(ls packages/db/migration-dist/migrations/*.js)"

FROM manifests AS production-dependencies
RUN pnpm install --frozen-lockfile --prod --filter @agentrail/db...

FROM ${AGENTRAIL_NODE_BASE}
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=production-dependencies /workspace /workspace
COPY --from=build /workspace/packages/db/migration-dist packages/db/migration-dist
COPY LICENSE NOTICE ./
COPY LICENSES/ LICENSES/
USER node
CMD ["node", "packages/db/migration-dist/src/cli/migrate.js"]
