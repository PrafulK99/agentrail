# The Antigravity run image: Google's Antigravity CLI (`agy`) on the shared
# base (`../base`), launched by its entrypoint. Like the other agents it is
# not pinned: Google's own installer puts in whatever version is current, and
# a run records the image digest and the version the CLI reports.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# The installer stages its download under $HOME and then runs `agy install`,
# which edits shell profiles there; the agent's home is the run's own folder,
# mounted over at run time, so both happen under a throwaway home and the
# binary itself goes straight onto the PATH with --dir. Measured: the binary
# is the whole install; nothing under that home is read afterwards.
RUN curl --fail --silent --show-error --location https://antigravity.google/cli/install.sh \
        | HOME=/opt/antigravity bash -s -- --dir /usr/local/bin \
    && test -x /usr/local/bin/agy \
    && rm -rf /opt/antigravity

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/antigravity/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
