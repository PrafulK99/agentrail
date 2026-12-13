# The OpenCode run image: OpenCode on the shared base (`../base`), launched by
# its entrypoint. Like the other agents it is not pinned; a run records the
# image digest and the version OpenCode reports.
ARG BASE_IMAGE
# The image this agent's own files go on: the `agent` stage below, with the
# CLI installed, everywhere but the image tests, which name one whose CLI is
# a stand-in (test/run-images.integration.test.ts) so no CLI is downloaded
# only to be replaced.
ARG AGENT=agent
FROM ${BASE_IMAGE} AS agent

# Into /usr/local, not npm's global prefix: that is the agent's home, which
# the run's own folder is mounted over.
RUN npm install --global --prefix /usr/local opencode-ai

FROM ${AGENT}

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/opencode/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
