# The Claude Code run image. Single use: one container per run, destroyed
# afterwards. No Argus service runs inside it, only the entrypoint script that
# launches the agent -- everything we need is observable from outside, through
# stdout, stderr, the mounted directories and the exit code.
#
# The machine itself is the shared base (`../base`), which `../build.sh` builds
# first and passes in, so every agent works in the same one.
#
# The agent is not pinned, on purpose. We build the image, whatever version of
# the agent is current goes in, and a run launched through the API records the
# image digest it started from plus the version the agent reported about
# itself. The environment version is recorded rather than controlled.
ARG BASE_IMAGE
# The image this agent's own files go on: the `agent` stage below, with the
# CLI installed, everywhere but the image tests, which name one whose CLI is
# a stand-in (test/run-images.integration.test.ts) so no CLI is downloaded
# only to be replaced.
ARG AGENT=agent
FROM ${BASE_IMAGE} AS agent

# Into /usr/local, not npm's global prefix: that is the agent's home, which
# the run's own folder is mounted over.
RUN npm install --global --prefix /usr/local @anthropic-ai/claude-code

FROM ${AGENT}

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/claude-code/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
