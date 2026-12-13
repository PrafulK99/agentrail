# Agentrail credential gateway map

The credential gateway holds the provider keys simulation runs use. A container presents a run token. The gateway swaps it for the real
key and forwards. This file is the canonical agent contract for this app.

**The one sentence the whole thing rests on:** the runner host is the machine
we have deliberately allowed arbitrary code to run on, and the key must not be
there. Everything else follows from that.

Provider traffic must match the HTTP method and raw path allowed for the
provider named by the signed run token. Check before resolving an endpoint
or obtaining a key. Probes and Cursor session exchange are answered by the
gateway. Persona and usage go to the control plane.

## Rules no machine can check

- **Nothing here holds back or changes a body**, but for a provider's
  refusal. Bodies stream through in both directions and are counted, never
  buffered. Holding one would change the timing of the thing the product
  exists to measure. A provider's answer is read only as a copy, after each
  chunk of it has gone on, for what it spent. Read whole are the answer to
  this gateway's own session trade, which no container sees, and an answer
  whose status could be a refusal, so a rate limit can be waited out; for
  that, the request's body is kept as it streams to the first try, to be
  sent again. A persona question is streamed too: its execution travels in a
  header this gateway sets, never in the body.
- **A run token is never logged, and no line is ever built from a raw URL.**
  The URL is where the token lives; admission strips it before anything else
  sees the request, and what is logged is the provider's own path.
- **A container is told "no" and never why.** Which part of a token failed is a
  hint to whoever is making them. The log carries the reason, because an
  operator needs the difference between a run that ended and a wrong secret.
  The 502s of the probe and of a persona question are the answers that name
  their reason, because a missing endpoint or key, or a control plane that
  will not answer, is this deployment's fault and not the token's.
- **A provider's own answer is forwarded untouched**, status and headers
  included. A gateway that rewrote either would be answering on behalf of a
  service it only forwards to, and an agent's retry logic reads exactly those.
  A rate limit the gateway waited out is not forwarded at all; the final
  answer -- the one after the wait, or the last refusal -- always is,
  untouched. The one exception is a session trade (Cursor), answered here so a
  session token never reaches a container; it is never forwarded, so nothing
  is rewritten.
- **A refusal always answers.** An upgrade that is neither accepted nor closed
  leaves an agent waiting on its own timeout — and Codex retries an upgrade
  five times before it falls back, so a dropped socket is five stalls.
- **A socket may not outlive its token**, on either transport. Admission is a
  moment, and both proxies hold that moment for as long as their connection
  lasts. It is not a guard that never fires: a container orphaned by a dead
  runner keeps going, holding a credential, with nothing else left that would
  stop it spending.
- **One fault is one call's.** A provider that will not answer is that call's
  failure and that call's log line (`warn`), never the process's: the gateway
  waits out a provider's rate limit; the agent decides on everything else.
  What is reported to Sentry is what only we can fix -- a run whose provider
  this deployment cannot serve (the 502s: no endpoint, no key, no session), a
  provider refusing our key (401, 403), a provider refusing for want of credit
  or quota (grouped by provider and reason), a handler that threw, usage that
  could not be read (that call's spend is lost), a usage or refusal report the
  control plane refused, a refusal forwarded before the control plane had
  taken it, a persona question the control plane could not be reached for --
  each logged at `error`, every time. A rate limit still standing when the
  gateway stopped waiting (its hold bound, or the token) is logged at `warn`
  and reported at `warning`, grouped the same way: capacity is short.
- **No trace header goes to a provider**, and Sentry never names anything
  after an incoming URL. Each forwarded call is a transaction of our own,
  `forward <provider>`, and the trace continues only to the control plane.

## Two things that are measured, not assumed

- **Codex does not read `OPENAI_BASE_URL`.** It is redirected only by its own
  configuration key, which is why [the Codex entrypoint](../simulation-runner/images/codex/entrypoint.sh) passes
  `-c openai_base_url` and the runner knows nothing about it.
- **Codex falls back to HTTPS when an upgrade fails**, after five attempts and
  about seven seconds. So a gateway without `websocket-proxy.ts` would still
  mediate Codex, slowly — the WebSocket half is worth building for the six
  wasted round trips and because a fallback is vendor behaviour that can
  disappear in any release, not because its absence would be a hole.

## Read before touching…

- [Self-hosting Agentrail](../../docs/self-hosting.md#simulations-optional---profile-simulations)
  covers starting the gateway with the simulations profile.
- [`src/config.ts`](src/config.ts) defines gateway settings.
- [`src/index.ts`](src/index.ts) owns startup and shutdown.
- Gateway tests live in [`test/`](test/).

## Before handing back

Run `typecheck` and `lint` for this package, and the test files you touched. Forwarding itself is
proven by putting a real agent through a real gateway and reporting what
happened — the same standard the runner holds for anything only a container can
show.
