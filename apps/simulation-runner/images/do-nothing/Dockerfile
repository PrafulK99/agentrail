# The do-nothing run image (runtime LLD 13.2): the shared base (`../base`)
# and an entrypoint that starts no agent. A gate's do-nothing run and each new
# image's baseline use it to record the setup, the seeds and the state reads
# with nothing the agent did in between. The same image runs install probes.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

COPY --chmod=0555 entrypoint.sh /usr/local/bin/argus-entrypoint

# The install probe (runtime LLD 11): the runner starts this image with
# argus-probe as the entrypoint to install one CLI release and read its help.
# TypeScript run by the image's Node, importing no package, as the driver is.
COPY --chmod=0555 probe/ /usr/local/lib/argus/probe/
RUN ln -s /usr/local/lib/argus/probe/argus-probe /usr/local/bin/argus-probe

USER 10001:10001
ENTRYPOINT ["/usr/local/bin/argus-entrypoint"]
