# The OpenClaw run image: OpenClaw on the shared base (`../base`), launched by
# its entrypoint. Like the other agents it is not pinned; a run records the
# image digest and the version OpenClaw reports.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# Into /usr/local, not npm's global prefix: that is the agent's home, which
# the run's own folder is mounted over. npm skips the package's install
# scripts unless allowed; measured on 2026.11.3, they only tidy files left by
# an earlier version and print a warning, and the CLI, its gateway and its ACP
# bridge all run without them.
RUN npm install --global --prefix /usr/local openclaw

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/openclaw/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
