# The brand discovery image: what one attempt's sandbox starts from.
# It is the run's browser image -- the base
# machine, the network proxy and its addon, Chromium behind the CDP proxy,
# the page log and the screen recording -- with one agent and the recorder
# that drives them on one machine, so an attempt's record is written by the
# same code as a run's.
#
# It is not an agent and no runner starts it: `../build.sh` builds it, and the
# image workflows push it to Vercel's own registry, since a sandbox can start
# only from an image held there. A Deploy that pushes it sets the API's
# BRAND_DISCOVERY_IMAGE to its digest in the same run, so the image moves with
# the API. Vercel does not run an image's ENTRYPOINT:
# the API starts the recorder with a command.
#
# Four things come from outside this folder, through named build contexts,
# so the recorder wraps lines, replaces secrets and checks reports with the
# same code as the runner and the API, and no second copy exists: `record`
# is the runner's `src/record`, whose `event-stream.ts` lands where the
# recorder's relative import names it; `simulation-tokens` is that package,
# built; `contracts` is `@agentrail/contracts`, built, and `readiness-contracts`
# is `@agentrail/readiness-contracts`, built, which contracts re-exports. All
# three land in a `node_modules` on Node's lookup path from the recorder, so
# the recorder imports them by their scoped names. The two contracts
# packages' runtime dependencies (zod, ipaddr.js, tldts, tldts-core) are
# installed at the top of that `node_modules`, at the exact versions their
# package.json files pin, so contracts and the recorder, which also imports
# zod, load the one copy.
ARG BROWSER_IMAGE
FROM ${BROWSER_IMAGE}

USER root

# Into /usr/local, not npm's global prefix, as the Claude Code run image does.
RUN npm install --global --prefix /usr/local @anthropic-ai/claude-code

COPY --chmod=0555 attempt-recorder.ts attempt-upload.ts attempt-tools.ts attempt-masking.ts attempt-keys-check.ts \
    /usr/local/lib/argus/discovery/
# The contracts packages' runtime dependencies first: npm removes from a
# `node_modules` what it did not install itself. Our own packages are copied
# below, not installed.
RUN --mount=type=bind,from=contracts,source=package.json,target=/tmp/contracts-package.json \
    --mount=type=bind,from=readiness-contracts,source=package.json,target=/tmp/readiness-contracts-package.json \
    cd /usr/local/lib/argus && npm install --no-save --no-package-lock $(node -p \
      "[...new Set(['/tmp/contracts-package.json', '/tmp/readiness-contracts-package.json'].flatMap((file) => Object.entries(require(file).dependencies).filter(([name]) => !name.startsWith('@agentrail/')).map(([name, version]) => name + '@' + version)))].join(' ')")
COPY --from=record --chmod=0444 event-stream.ts /usr/local/lib/src/record/event-stream.ts
COPY --from=simulation-tokens --chmod=0444 package.json \
    /usr/local/lib/argus/node_modules/@agentrail/simulation-tokens/package.json
COPY --from=simulation-tokens --chmod=0444 dist/ \
    /usr/local/lib/argus/node_modules/@agentrail/simulation-tokens/dist/
COPY --from=contracts --chmod=0444 package.json \
    /usr/local/lib/argus/node_modules/@agentrail/contracts/package.json
COPY --from=contracts --chmod=0444 dist/ \
    /usr/local/lib/argus/node_modules/@agentrail/contracts/dist/
COPY --from=readiness-contracts --chmod=0444 package.json \
    /usr/local/lib/argus/node_modules/@agentrail/readiness-contracts/package.json
COPY --from=readiness-contracts --chmod=0444 dist/ \
    /usr/local/lib/argus/node_modules/@agentrail/readiness-contracts/dist/
# What has Node load event-stream.ts as a module, as the base does for its
# own files.
RUN printf '%s\n' '{"type":"module"}' >/usr/local/lib/src/package.json
# `COPY --chmod` gives the file's mode to every folder on its path, even one
# that already exists, and the agent user the recorder runs everything as
# cannot enter a folder at 0444 (measured: the recorder's imports fail).
# So every folder those copies touched is made 0555 once they are done.
RUN find /usr/local/lib/argus/discovery /usr/local/lib/src \
        /usr/local/lib/argus/node_modules/@agentrail -type d -exec chmod 0555 {} + \
    && chmod 0555 /usr/local/lib/argus/node_modules

# Where the record is written, where the proxy leaves its CA, and where the
# API writes the attempt's input: the agent user's, since the recorder and
# everything it starts run as that user.
RUN install -d -o 10001 -g 10001 /record /browser /ca /run/argus /home/agent/work

USER 10001:10001
WORKDIR /home/agent
ENTRYPOINT []
