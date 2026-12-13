import type { AgentProcess } from './agent-process.ts';
import { field, type JsonObject, stringField } from './json.ts';

/** One message from an agent that speaks JSON-RPC over its stdio. */
export type JsonRpcMessage =
  /** An answer to one of our requests, with the method we asked. */
  | {
      readonly kind: 'response';
      readonly method: string | undefined;
      readonly result: unknown;
      readonly error: unknown;
    }
  /** The agent asking us something; it waits for `respond`. */
  | {
      readonly kind: 'request';
      readonly id: unknown;
      readonly method: string;
      readonly params: unknown;
    }
  | {
      readonly kind: 'notification';
      readonly method: string;
      readonly params: unknown;
    };

/**
 * Our side of a JSON-RPC conversation over the agent's stdin and stdout:
 * numbered requests, and which method each answer belongs to.
 */
export class JsonRpcPeer {
  private readonly agent: AgentProcess;
  private nextId = 0;
  private readonly pending = new Map<number, string>();

  constructor(agent: AgentProcess) {
    this.agent = agent;
  }

  request(method: string, params: unknown): void {
    this.nextId += 1;
    this.pending.set(this.nextId, method);
    this.agent.write(
      JSON.stringify({ jsonrpc: '2.0', id: this.nextId, method, params }),
    );
  }

  notify(method: string, params?: unknown): void {
    this.agent.write(
      JSON.stringify(
        params === undefined
          ? { jsonrpc: '2.0', method }
          : { jsonrpc: '2.0', method, params },
      ),
    );
  }

  respond(id: unknown, result: unknown): void {
    this.agent.write(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }

  /** What a parsed line is, or `undefined` for one that is none of the three. */
  read(message: JsonObject): JsonRpcMessage | undefined {
    const method = stringField(message, 'method');
    const hasId = 'id' in message;
    if (method !== undefined) {
      return hasId
        ? {
            kind: 'request',
            id: message.id,
            method,
            params: field(message, 'params'),
          }
        : { kind: 'notification', method, params: field(message, 'params') };
    }
    if (!hasId) return undefined;
    const id = message.id;
    const asked = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (typeof id === 'number') this.pending.delete(id);
    return {
      kind: 'response',
      method: asked,
      result: field(message, 'result'),
      error: field(message, 'error'),
    };
  }
}
