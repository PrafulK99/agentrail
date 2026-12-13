# The Muse Code run image: Meta's `muse` CLI on the shared base (`../base`),
# launched by its entrypoint. Like the other agents it is not pinned: Meta's
# own installer puts in whatever its stable channel names, and a run records
# the image digest and the version the CLI reports.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# The installer puts a launcher script under $HOME, and the launcher fetches
# the native binary beside itself. The agent's home is the run's own folder,
# mounted over at run time, so it installs into /opt; the native binary is
# linked onto the PATH directly, not the launcher, whose every start would
# otherwise check Meta's channel and could swap the binary mid-run.
# Measured (2026-11-12): the channel, release manifest and binary download
# need no sign-in; the Linux binary is about 460 MB.
RUN curl --fail --silent --show-error --location https://dev.meta.ai/install.sh \
        | HOME=/opt/muse MUSE_INSTALL_DIR=/opt/muse/bin MUSE_NO_MODIFY_PATH=1 bash \
    && ln -s "/opt/muse/bin/muse-bin-$(cat /opt/muse/bin/.muse-version)" /usr/local/bin/muse

# Updates off: a run is the version the image was built with, and the record
# says which one that was.
ENV MUSE_NO_AUTO_UPDATE=1

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/muse-code/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
