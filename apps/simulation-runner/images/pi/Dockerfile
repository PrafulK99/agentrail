# The Pi run image: Pi's coding agent on the shared base (`../base`), launched
# by its entrypoint. Like the other agents it is not pinned; a run records the
# image digest and the version Pi reports.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# Into /usr/local, not npm's global prefix: that is the agent's home, which
# the run's own folder is mounted over.
RUN npm install --global --prefix /usr/local @earendil-works/pi-coding-agent

# Pi's model catalogue, refreshed from pi.dev now, as a user's Pi refreshes it
# at start: a run starts with PI_OFFLINE, and Pi's bundled catalogue lags
# (gemini-4-carbon is missing from 1.5.2's). Pi stores a provider's catalogue
# only when that provider has a key, so each gets a placeholder here; nothing
# but the catalogue is kept. The entrypoint copies it into the run's Pi
# directory.
RUN mkdir -p /tmp/pi-catalogue /usr/local/share/argus-pi \
  && PI_CODING_AGENT_DIR=/tmp/pi-catalogue PI_TELEMETRY=0 \
    ANTHROPIC_API_KEY=x OPENAI_API_KEY=x GEMINI_API_KEY=x XAI_API_KEY=x \
    DEEPSEEK_API_KEY=x META_API_KEY=x \
    pi update --models \
  && install -m 0444 /tmp/pi-catalogue/models-store.json \
    /usr/local/share/argus-pi/models-store.json \
  && rm -r /tmp/pi-catalogue

# Its adapter for the base's driver: how this agent is kept live, how its
# questions are seen, and how a reply reaches it.
COPY --chmod=0555 driver/ /usr/local/lib/argus/pi/driver/
COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
