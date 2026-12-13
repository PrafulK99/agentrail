import { AcpAdapter } from '../../base/driver/acp-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';

/**
 * OpenClaw, kept live through `openclaw acp` (the base's `AcpAdapter`): its
 * ACP bridge over stdio, talking to the OpenClaw gateway the entrypoint
 * started in the same container.
 *
 * Measured on 2026-11-12 with 2026.11.3: `initialize` and `session/new` are
 * answered with no `authenticate` call -- the bridge reaches the gateway with
 * the token in `OPENCLAW_GATEWAY_TOKEN`. The bridge refuses per-session MCP
 * servers (its docs: "Bridge mode rejects per-session MCP server requests"),
 * so `session/new` hands it none and the run's servers are in the gateway's
 * own configuration, which the entrypoint writes.
 *
 * Its own ask tool needs a paired WebSocket client and the bridge does not
 * relay it, so a question OpenClaw asks is the end of its turn, answered there.
 *
 * Measured on 2026-11-14: the bridge reports a turn that ended on a failed
 * model call as an ordinary end (`stopReason: "end_turn"`, nothing said), so
 * the stream cannot tell one from the other. A refusal -- a rate limit, an
 * overload, a spent credit balance or quota -- is reported to the control
 * plane by the credential gateway, which ends the run as the provider's.
 */
export class OpenClawAdapter extends AcpAdapter {
  constructor(agent: AgentProcess, note: (text: string) => void) {
    super(agent, note, { name: 'openclaw' });
  }
}
