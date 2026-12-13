# The base every run image starts from. It holds what an ordinary developer
# machine has and nothing about any agent: each agent's image adds
# its own CLI and launch script on top, so every agent works in the same
# machine and a difference between two runs is the agents', not their images'.
#
# Nothing is pinned beyond Node, on purpose. The weekly refresh rebuilds this
# from the current Ubuntu 24.04 and the current Go and Rust releases, and a run
# records the image digest it started from. The environment version is
# recorded rather than controlled.

# Node comes from the official image rather than a download, so it is the
# exact build every earlier run used.
FROM node:24.19.0-bookworm-slim AS node

FROM node AS json-lines
COPY --from=contracts src/json-lines.ts /json-lines.ts
RUN node --input-type=module -e "import {stripTypeScriptTypes} from 'node:module'; import {readFileSync,writeFileSync} from 'node:fs'; writeFileSync('/json-lines.js', stripTypeScriptTypes(readFileSync('/json-lines.ts', 'utf8')))"

FROM ubuntu:24.04

ARG TARGETARCH

# Compilers, the headers native packages build against (Python's, Ruby's,
# Postgres's, OpenSSL's, SQLite's, libyaml's for Rails), the languages Ubuntu
# ships, and the everyday command-line tools. `sudo` is how the agent installs
# anything else, as a developer would. `ruby-bundler` is what puts the plain
# `bundle` command on the PATH: Ubuntu's Ruby carries bundler only as
# `bundle3.2`, and every Ruby project says `bundle install`.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
        build-essential \
        ca-certificates \
        curl \
        file \
        git \
        jq \
        less \
        libffi-dev \
        libpq-dev \
        libsqlite3-dev \
        libssl-dev \
        libyaml-dev \
        pkg-config \
        postgresql-client \
        procps \
        python3 \
        python-is-python3 \
        python3-dev \
        python3-pip \
        python3-venv \
        ripgrep \
        ruby-bundler \
        ruby-full \
        sqlite3 \
        sudo \
        unzip \
        wget \
        xz-utils \
        zip \
        zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
# pnpm and yarn through corepack, which fetches the version a project asks for
# into the agent's home on first use.
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
    && corepack enable

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

# Go's current release, checked against the checksum go.dev publishes for it.
RUN release=$(curl --fail --silent --show-error --location 'https://go.dev/dl/?mode=json' \
        | jq --raw-output --arg file "linux-${TARGETARCH}.tar.gz" \
            '[.[0].files[] | select(.kind == "archive" and (.filename | endswith($file)))][0] | "\(.filename) \(.sha256)"') \
    && set -- $release \
    && curl --fail --silent --show-error --location --output /tmp/go.tar.gz "https://go.dev/dl/$1" \
    && echo "$2  /tmp/go.tar.gz" | sha256sum --check --quiet \
    && tar -C /usr/local -xzf /tmp/go.tar.gz \
    && rm /tmp/go.tar.gz

# Rust's current stable, through rustup, into /usr/local so every user has it.
RUN case "${TARGETARCH}" in amd64) triple=x86_64 ;; arm64) triple=aarch64 ;; esac \
    && curl --fail --silent --show-error --location --output /tmp/rustup-init \
        "https://static.rust-lang.org/rustup/dist/${triple}-unknown-linux-gnu/rustup-init" \
    && chmod +x /tmp/rustup-init \
    && RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo \
        /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain stable \
    && rm /tmp/rustup-init

# A high, fixed uid so the bind-mounted directories have one owner to agree
# with on any host. The agent is not root -- Claude Code refuses to skip its
# permission prompts as root -- but may use sudo without a password.
RUN useradd --create-home --uid 10001 --shell /bin/bash agent \
    && printf '%s\n' 'agent ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/agent \
    && chmod 0440 /etc/sudoers.d/agent

# The workspace is a bind mount written by the host's user, not the agent's.
# Git refuses to read a repository owned by someone else, which would deny the
# agent `git log`, `git blame` and every other command in its own checkout.
RUN git config --system --add safe.directory /workspace

# What every agent's launch script does around its agent; each sources it.
COPY --chmod=0444 entrypoint-lib.sh /usr/local/lib/argus-entrypoint-lib.sh
COPY --chmod=0444 trust-run-ca.sh /usr/local/lib/argus-trust-run-ca.sh

# The driver every agent runs under (`run_agent` in the library above), which
# keeps the agent in one live session and answers its questions through the
# run's persona. TypeScript, run by this image's Node directly: each agent's
# image adds its own adapter beside it, under /usr/local/lib/argus/<agent>/.
# The package file is what has Node load the files as modules.
COPY --chmod=0555 driver/ /usr/local/lib/argus/base/driver/
RUN printf '%s\n' '{"type":"module"}' >/usr/local/lib/argus/package.json

# Playwright MCP, which every agent is given when its run has a browser: it
# drives the browser container's Chromium over CDP (runtime LLD 7.2), so it
# needs no browser of its own. Installed before NPM_CONFIG_PREFIX points npm
# at the agent's home, which the run's mount hides.
RUN npm install --global @playwright/mcp@0.0.84

# The network proxy, which the runner starts from this same image in a
# container of its own beside each run, as the run network's gateway
# (network-proxy.sh says how). iptables and ip are its, not the agent's: the
# agent's container holds no NET_ADMIN, so both are inert there. certutil
# puts the run's CA into the NSS database Chromium reads (trust_run_ca).
#
# mitmproxy is pinned, in a virtual environment of its own: Ubuntu refuses a
# system-wide pip install, and the addon is written against this version's
# hooks (measured with 12.3.1, 2026-11-04).
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
        iproute2 \
        iptables \
        libnss3-tools \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/argus/mitmproxy \
    && /opt/argus/mitmproxy/bin/pip install --no-cache-dir mitmproxy==12.3.1 disposable-email-domains==0.0.298 \
    # A folder `COPY --chmod` creates takes the file's mode, and 0444 cannot be
    # entered. A run's proxy is root and never noticed; a brand discovery
    # attempt starts the proxy as the agent user, which must read the addon.
    && install -d -m 0555 /usr/local/lib/argus/network-proxy
COPY --chmod=0555 network-proxy.sh /usr/local/bin/argus-network-proxy
COPY --chmod=0444 network-proxy/addon.py /usr/local/lib/argus/network-proxy/addon.py
COPY --chmod=0444 network-proxy/disposable_domains.py /usr/local/lib/argus/network-proxy/disposable_domains.py
COPY --chmod=0444 network-proxy/exchange_record.py /usr/local/lib/argus/network-proxy/exchange_record.py
COPY --chmod=0444 network-proxy/listener_clients.py /usr/local/lib/argus/network-proxy/listener_clients.py
COPY --chmod=0444 network-proxy/recorded_headers.py /usr/local/lib/argus/network-proxy/recorded_headers.py
COPY --chmod=0444 network-proxy/proxy_rules.py /usr/local/lib/argus/network-proxy/proxy_rules.py
COPY --chmod=0444 network-proxy/seen_credentials.py /usr/local/lib/argus/network-proxy/seen_credentials.py
COPY --chmod=0444 network-proxy/site_hosts.py /usr/local/lib/argus/network-proxy/site_hosts.py

# What the proxy container runs by `docker exec` before and after the agent:
# the seed requests, the sign-in and the state reads (setup/argus-setup.ts).
# TypeScript run by this image's Node, importing no package, as the driver is.
COPY --chmod=0555 setup/ /usr/local/lib/argus/base/setup/
RUN ln -s /usr/local/lib/argus/base/setup/argus-setup.ts /usr/local/bin/argus-setup

# What the agent installs for itself goes under its home, which is the run's
# own mounted folder: npm's global packages in ~/.local, gems in ~/.gem,
# crates in ~/.cargo, Go modules in ~/go (Go's own default). Python packages go
# into a virtual environment or through uv, as Ubuntu requires. Nothing is
# baked into the home here, because the mount hides it.
#
# SHELL, because nothing sets it for a process Docker starts and agents read
# it: without it, Claude Code tells its model the shell is "unknown".
ENV LANG=C.UTF-8 \
    SHELL=/bin/bash \
    NPM_CONFIG_PREFIX=/home/agent/.local \
    GEM_HOME=/home/agent/.gem \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/home/agent/.cargo \
    PATH=/home/agent/.local/bin:/home/agent/.gem/bin:/home/agent/.cargo/bin:/home/agent/go/bin:/usr/local/cargo/bin:/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

COPY --from=json-lines /json-lines.js /usr/local/lib/node_modules/@agentrail/contracts/dist/json-lines.js
COPY --from=contracts package.json /usr/local/lib/node_modules/@agentrail/contracts/package.json

WORKDIR /workspace
