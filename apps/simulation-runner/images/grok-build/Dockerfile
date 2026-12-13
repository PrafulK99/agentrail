# The Grok Build run image: xAI's `grok` CLI on the shared base (`../base`),
# launched by its entrypoint. Like the other agents it is not pinned: xAI's
# own installer puts in whatever version is current, and a run records the
# image digest and the version the CLI reports.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# The installer downloads one binary under $HOME/.grok; the agent's home is the
# run's own folder, mounted over at run time, so it installs into /opt. Run as
# root with /usr/local/bin on the PATH, it links `grok` there itself.
RUN curl --fail --silent --show-error --location https://x.ai/cli/install.sh \
        | HOME=/opt/grok bash \
    && grok --version

# What every run of this image holds to, whoever the run is: the model
# catalogue's models only, and xAI's on the Responses API (see the files).
# Root-owned under /etc, the system layer Grok reads beneath the user's own.
COPY managed_config.toml requirements.toml /etc/grok/

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/grok-build/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
