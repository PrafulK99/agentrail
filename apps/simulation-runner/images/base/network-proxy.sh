#!/bin/bash
# The network proxy's start: the run network's gateway, its rules, then
# mitmproxy with the run's addon (network-proxy/addon.py).
#
# The runner starts this in a container of its own, from the run's own image,
# as root with NET_ADMIN and IPv4 forwarding on, joined to two networks it
# made for this run alone: the run network, which the agent's and the
# browser's containers sit on, and an outside network with internet access.
# Those containers hold no NET_ADMIN, so nothing in them can change what
# follows: the rules are in this container's namespace, not theirs.
#
# Every TCP connection that arrives from the run network goes to mitmproxy's
# transparent listener, and every DNS question on UDP 53 to its DNS listener.
# mitmproxy's own connections leave through OUTPUT, which no redirect rule
# sees, so nothing is exempted by a uid or a mark. Other UDP and ping are
# forwarded out unrecorded.
#
# An SDK setup's proxy (AGENTRAIL_PROXY_MODE=setup) is the exception, because its
# agent works in a customer's private code and runs the customer's install
# scripts. Everything above still happens, and then:
#
# - nothing is forwarded, so other UDP (QUIC included) and ping go nowhere;
# - each name in AGENTRAIL_SETUP_ALLOWED_HOSTS is resolved once, here, before
#   anything can change what it resolves to, and the addon reaches it over
#   TLS at those addresses alone;
# - mitmproxy's own output may go only to loopback, where Docker's resolver
#   for this container is, back to the run network on connections the run
#   opened, to the DNS servers Docker forwards to from this container, to
#   those addresses on 443, and to the gateway's load balancer subnets
#   (AGENTRAIL_GATEWAY_ALB_CIDRS) on the gateway's port: mitmdump runs as root
#   like everything here, so its traffic is told apart by where it goes,
#   never by who sends it;
# - IPv6 sends and forwards nothing but loopback.
#
# The setup host's own firewall is the floor beneath this, which holds even
# if this container is wrong. #514's allowlist (`network-proxy.sh` and
# `network-proxy.py` at d67be476d, on the proxy main has since replaced) is
# the design this follows.
#
# Anything that goes wrong here is said on stderr and ends the container,
# which the runner reads as the run never starting.
set -euo pipefail

if [[ -z "${AGENTRAIL_GATEWAY_ALB_CIDRS+x}" && -n "${ARGUS_GATEWAY_ALB_CIDRS+x}" ]]; then
  export AGENTRAIL_GATEWAY_ALB_CIDRS="$ARGUS_GATEWAY_ALB_CIDRS"
fi
if [[ -z "${AGENTRAIL_GATEWAY_PORT+x}" && -n "${ARGUS_GATEWAY_PORT+x}" ]]; then
  export AGENTRAIL_GATEWAY_PORT="$ARGUS_GATEWAY_PORT"
fi
if [[ -z "${AGENTRAIL_OUTSIDE_GATEWAY+x}" && -n "${ARGUS_OUTSIDE_GATEWAY+x}" ]]; then
  export AGENTRAIL_OUTSIDE_GATEWAY="$ARGUS_OUTSIDE_GATEWAY"
fi
if [[ -z "${AGENTRAIL_OUTSIDE_SUBNET+x}" && -n "${ARGUS_OUTSIDE_SUBNET+x}" ]]; then
  export AGENTRAIL_OUTSIDE_SUBNET="$ARGUS_OUTSIDE_SUBNET"
fi
if [[ -z "${AGENTRAIL_PROXY+x}" && -n "${ARGUS_PROXY+x}" ]]; then
  export AGENTRAIL_PROXY="$ARGUS_PROXY"
fi
if [[ -z "${AGENTRAIL_PROXY_MODE+x}" && -n "${ARGUS_PROXY_MODE+x}" ]]; then
  export AGENTRAIL_PROXY_MODE="$ARGUS_PROXY_MODE"
fi
if [[ -z "${AGENTRAIL_RUN_GATEWAY+x}" && -n "${ARGUS_RUN_GATEWAY+x}" ]]; then
  export AGENTRAIL_RUN_GATEWAY="$ARGUS_RUN_GATEWAY"
fi
if [[ -z "${AGENTRAIL_RUN_SUBNET+x}" && -n "${ARGUS_RUN_SUBNET+x}" ]]; then
  export AGENTRAIL_RUN_SUBNET="$ARGUS_RUN_SUBNET"
fi
if [[ -z "${AGENTRAIL_SETUP_ALLOWED_HOSTS+x}" && -n "${ARGUS_SETUP_ALLOWED_HOSTS+x}" ]]; then
  export AGENTRAIL_SETUP_ALLOWED_HOSTS="$ARGUS_SETUP_ALLOWED_HOSTS"
fi

setup=false
if [[ ${AGENTRAIL_PROXY_MODE:-} == setup ]]; then
  setup=true
  : "${AGENTRAIL_SETUP_ALLOWED_HOSTS:?the names a setup may reach were not given}"
  : "${AGENTRAIL_GATEWAY_PORT:?the port of the credential gateway was not given}"
  : "${AGENTRAIL_GATEWAY_ALB_CIDRS:?the subnets of the gateway load balancer were not given, so a setup could not reach the gateway}"
fi

# No apostrophe in these messages: inside a double-quoted expansion bash
# reads one as the start of a quoted string, and the lines after it vanish.
: "${AGENTRAIL_RUN_SUBNET:?the subnet of the run network was not given}"
: "${AGENTRAIL_RUN_GATEWAY:?the gateway address of the run network was not given}"
: "${AGENTRAIL_OUTSIDE_SUBNET:?the subnet of the outside network was not given}"
: "${AGENTRAIL_OUTSIDE_GATEWAY:?the gateway address of the outside network was not given}"
: "${AGENTRAIL_PROXY:?the proxy input of the run was not given}"

# Docker's connected route for each network names the interface it is on and
# this container's own address there.
read -r run_interface own_address < <(
  ip -4 -o route show "$AGENTRAIL_RUN_SUBNET" | awk '{ for (i = 1; i < NF; i++) { if ($i == "dev") d = $(i + 1); if ($i == "src") s = $(i + 1) } print d, s }'
)
read -r outside_interface outside_address < <(
  ip -4 -o route show "$AGENTRAIL_OUTSIDE_SUBNET" | awk '{ for (i = 1; i < NF; i++) { if ($i == "dev") d = $(i + 1); if ($i == "src") s = $(i + 1) } print d, s }'
)
if [[ -z ${run_interface:-} || -z ${own_address:-} || -z ${outside_interface:-} || -z ${outside_address:-} ]]; then
  echo "this container is not on both of the run's networks: $(ip -4 -o route show | tr '\n' ';')" >&2
  exit 1
fi
prefix_length=${AGENTRAIL_RUN_SUBNET#*/}

# The run network's gateway address. Docker gives every container on the run
# network `default via` it but refuses to give it to a container, and the
# bridge on the host holds no address (the network inhibits it), so the
# address this container adds is the only one: every packet the agent and
# the browser send off their own machine comes here.
ip addr add "$AGENTRAIL_RUN_GATEWAY/$prefix_length" dev "$run_interface"
# This container's own way out is the outside network, whichever network
# Docker made the default route.
ip route replace default via "$AGENTRAIL_OUTSIDE_GATEWAY" dev "$outside_interface"

iptables -t nat -A PREROUTING -i "$run_interface" -p tcp -j REDIRECT --to-ports 8080
iptables -t nat -A PREROUTING -i "$run_interface" -p udp --dport 53 -j REDIRECT --to-ports 15353
iptables -t nat -A POSTROUTING -o "$outside_interface" -j MASQUERADE
iptables -P FORWARD DROP
if ! $setup; then
  iptables -A FORWARD -i "$run_interface" -o "$outside_interface" -j ACCEPT
  iptables -A FORWARD -i "$outside_interface" -o "$run_interface" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
fi
# A connection to one of this container's own addresses would be redirected
# into mitmproxy with itself as the original destination, and mitmproxy
# would connect to itself without end (measured: about 28,000 connections
# from one curl). That is each run-side address and the outside one, which
# the run network reaches through its default route. Nothing in a run has a
# reason to reach them.
for address in "$own_address" "$AGENTRAIL_RUN_GATEWAY" "$outside_address"; do
  iptables -A INPUT -i "$run_interface" -p tcp -m conntrack --ctorigdst "$address" \
    -j REJECT --reject-with tcp-reset
done

if $setup; then
  # Each listed name's addresses, read now, while lookups still go out.
  # Through the container's own resolver, so a name the runner set on this
  # container resolves as it does for any program here. A name that does not
  # resolve stays listed with no address, so the addon can say why it is
  # never reached.
  pinned='{}'
  addresses=()
  for name in ${AGENTRAIL_SETUP_ALLOWED_HOSTS//,/ }; do
    found=$(getent ahostsv4 "$name" | awk '$2 == "STREAM" { print $1 }' | sort -u || true)
    pinned=$(jq --compact-output --arg name "$name" --arg found "$found" \
      '. + { ($name): ($found | split("\n") | map(select(. != ""))) }' <<<"$pinned")
    for address in $found; do addresses+=("$address"); done
  done
  export AGENTRAIL_SETUP_PINNED=$pinned

  # The servers Docker's resolver forwards to from this container's own
  # namespace, as Docker writes them into its resolv.conf: `host(...)` ones
  # are asked from the host's namespace, past these rules, and need nothing.
  dns_servers=()
  for server in $(sed -n 's/^# ExtServers: \[\(.*\)\]$/\1/p' /etc/resolv.conf); do
    if [[ $server =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then dns_servers+=("$server"); fi
  done

  iptables -A OUTPUT -o lo -j ACCEPT
  iptables -A OUTPUT -o "$run_interface" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  for server in "${dns_servers[@]}"; do
    iptables -A OUTPUT -o "$outside_interface" -d "$server" -p udp --dport 53 -j ACCEPT
    iptables -A OUTPUT -o "$outside_interface" -d "$server" -p tcp --dport 53 -j ACCEPT
  done
  for address in "${addresses[@]}"; do
    iptables -A OUTPUT -o "$outside_interface" -d "$address" -p tcp --dport 443 -j ACCEPT
  done
  for cidr in ${AGENTRAIL_GATEWAY_ALB_CIDRS//,/ }; do
    iptables -A OUTPUT -o "$outside_interface" -d "$cidr" -p tcp --dport "$AGENTRAIL_GATEWAY_PORT" -j ACCEPT
  done
  iptables -A OUTPUT -j DROP
  ip6tables -A INPUT -i lo -j ACCEPT
  ip6tables -A OUTPUT -o lo -j ACCEPT
  ip6tables -P INPUT DROP
  ip6tables -P FORWARD DROP
  ip6tables -P OUTPUT DROP
fi

# A fresh configuration directory, so mitmproxy makes this run's CA on start;
# its private key never leaves this container. The addon copies the public
# half to /ca/run-ca.pem and prints the listening line once every listener is
# up.
confdir=/run/argus-mitmproxy
mkdir -m 0700 "$confdir"

# The addon's lines are the run's network.jsonl, on this container's stdout,
# through descriptor 3. mitmproxy's own console goes to stderr, which the
# runner keeps out of the record, and prints no flows: a flow's URL can carry
# the real key once it is swapped in (measured).
#
# A setup has no argus-setup, so no second listener, and its proxy connects
# to a server only once it knows what the connection is (`lazy`): a TLS
# connection is sent to its name's address before anything leaves, rather
# than to wherever the agent aimed it.
if $setup; then
  modes=(--mode transparent@8080 --mode dns@15353 --set connection_strategy=lazy)
else
  modes=(--mode transparent@8080 --mode dns@15353 --mode regular@127.0.0.1:8081)
fi
exec 3>&1 1>&2
exec /opt/argus/mitmproxy/bin/mitmdump \
  "${modes[@]}" \
  --set confdir="$confdir" \
  --set flow_detail=0 \
  --set termlog_verbosity=warn \
  -s /usr/local/lib/argus/network-proxy/addon.py
