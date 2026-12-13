# The run's browser (runtime LLD 6): Chromium on a virtual screen, reachable
# only through the CDP proxy that holds its debugging pipe, with the screen
# recorded and every page event and control command logged to /browser.
#
# Built FROM the run base like an agent's image, so it has the base's
# entrypoint library (trust_run_ca) and Node, which runs the proxy and the
# recorder as TypeScript with no package. It is not an agent: the runner
# starts it from the image it was deployed with, beside the agent's
# container, when a run names a browser setup.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

USER root

# Xvfb is the screen, ffmpeg records it and takes the screenshots. Chromium
# is Playwright's build, pinned, with the system libraries it needs.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/argus/playwright
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
        ffmpeg \
        xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && npx --yes playwright@1.64.1 install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" \
    && ln -s "$(ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-*/chrome-linux*/chrome | head -1)" \
        /usr/local/bin/argus-chromium

# Chromium's own prompts (save password, translate, notifications) would sit
# over the page the agent reads. Playwright's build is Chrome for Testing,
# which reads its managed policy here, not under /etc/chromium (checked in
# chrome://policy). The directory is made first: COPY --chmod would give it
# the file's mode, and a policy directory Chrome cannot enter is ignored.
RUN install -d -m 0755 /etc/opt/chrome_for_testing/policies/managed
COPY --chmod=0444 policy.json /etc/opt/chrome_for_testing/policies/managed/argus.json

COPY --chmod=0555 cdp-proxy.ts recorder.ts /usr/local/lib/argus/browser/
COPY --chmod=0555 argus-browser /usr/local/bin/argus-browser
COPY --chmod=0444 NOTICE LICENSE /usr/local/share/doc/argus-browser/

USER 10001:10001
WORKDIR /home/agent
ENTRYPOINT ["/usr/local/bin/argus-browser"]
