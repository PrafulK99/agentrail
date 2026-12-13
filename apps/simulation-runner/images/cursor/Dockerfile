# The Cursor run image: Cursor's CLI on the shared base (`../base`), launched
# by its entrypoint. Like the other agents it is not pinned: Cursor's own
# installer puts in whatever version is current, and a run records the image
# digest and the version the CLI reports.
ARG BASE_IMAGE
# The image this agent's own files go on: the `agent` stage below, with the
# CLI installed, everywhere but the image tests, which name one whose CLI is
# a stand-in (test/run-images.integration.test.ts) so no CLI is downloaded
# only to be replaced.
ARG AGENT=agent
FROM ${BASE_IMAGE} AS agent

# The installer writes under $HOME; the agent's home is the run's own folder,
# mounted over at run time, so it installs into /opt and links the CLI onto
# the PATH.
RUN curl --fail --silent --show-error --location https://cursor.com/install \
        | HOME=/opt/cursor bash \
    && ln -s "$(readlink -f /opt/cursor/.local/bin/agent)" /usr/local/bin/agent

FROM ${AGENT}

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/cursor/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
