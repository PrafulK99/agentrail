/**
 * Raw CDP over Node's built-in WebSocket, for a connector inspection's
 * sign-in in the runner process (runtime LLD 26). Ported from the image's
 * `images/base/driver/cdp.ts`, which the runner cannot import: images import
 * nothing and are built apart from this app. Keep the two in step.
 *
 * One connection to the browser endpoint the CDP proxy names at
 * `/json/version`; commands are answered by id, on the browser's own session
 * or on a page session from `Target.attachToTarget { flatten: true }`; every
 * event goes to the listeners, with its session.
 */

/** An event from the browser, with the session it arrived on. */
export interface CdpEvent {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly sessionId: string | undefined;
}

/** The browser answered a command with an error. */
export class CdpCommandError extends Error {
  readonly method: string;
  readonly code: number | undefined;
  constructor(method: string, error: { code?: number; message?: string }) {
    super(`${method} failed: ${error.message ?? JSON.stringify(error)}`);
    this.name = 'CdpCommandError';
    this.method = method;
    this.code = error.code;
  }
}

/** The connection closed before a command was answered. */
export class CdpClosedError extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`the browser connection closed before ${method} arrived`);
    this.name = 'CdpClosedError';
    this.method = method;
  }
}

/** The endpoint did not give a debugger URL, or the socket would not open. */
export class CdpConnectError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CdpConnectError';
  }
}

export interface CdpConnection {
  send(
    method: string,
    params?: Readonly<Record<string, unknown>>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  onEvent(listener: (event: CdpEvent) => void): void;
  /** Resolves when the socket has closed, for whatever reason. */
  readonly closed: Promise<void>;
  close(): void;
}

/**
 * Connects to the browser endpoint at `httpEndpoint` (`http://<address>:9222`).
 * `signal` stops the wait: a stalled endpoint never holds a stopped
 * inspection, and the half-open socket is closed. A stop rejects with the
 * signal's reason; the caller reads the signal to say why.
 */
export async function connectCdp(
  httpEndpoint: string,
  signal: AbortSignal,
): Promise<CdpConnection> {
  let answer: Response;
  try {
    answer = await fetch(`${httpEndpoint}/json/version`, { signal });
  } catch (error: unknown) {
    if (error instanceof TypeError) {
      throw new CdpConnectError(`${httpEndpoint}/json/version did not answer`, {
        cause: error,
      });
    }
    throw error;
  }
  if (!answer.ok) {
    throw new CdpConnectError(
      `${httpEndpoint}/json/version answered ${String(answer.status)}`,
    );
  }
  const version = (await answer.json()) as { webSocketDebuggerUrl?: unknown };
  signal.throwIfAborted();
  if (typeof version.webSocketDebuggerUrl !== 'string') {
    throw new CdpConnectError(
      `${httpEndpoint}/json/version named no webSocketDebuggerUrl`,
    );
  }

  const socket = new WebSocket(version.webSocketDebuggerUrl);
  const stopOpening = () => {
    socket.close();
  };
  signal.addEventListener('abort', stopOpening, { once: true });
  try {
    await new Promise<void>((opened, failed) => {
      socket.addEventListener('open', () => opened(), { once: true });
      socket.addEventListener(
        'error',
        () =>
          failed(
            new CdpConnectError(
              `the socket to ${String(version.webSocketDebuggerUrl)} would not open`,
            ),
          ),
        { once: true },
      );
      signal.addEventListener(
        'abort',
        () =>
          failed(
            new CdpConnectError(
              'the inspection stopped before the browser connection opened',
              { cause: signal.reason },
            ),
          ),
        { once: true },
      );
    });
  } finally {
    signal.removeEventListener('abort', stopOpening);
  }

  let nextId = 1;
  const pending = new Map<
    number,
    {
      method: string;
      answered: (result: Record<string, unknown>) => void;
      failed: (error: Error) => void;
    }
  >();
  const listeners: ((event: CdpEvent) => void)[] = [];

  socket.addEventListener('message', (message: MessageEvent) => {
    const data = JSON.parse(String(message.data)) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
      result?: Record<string, unknown>;
      error?: { code?: number; message?: string };
    };
    if (typeof data.id === 'number') {
      const waiting = pending.get(data.id);
      if (waiting === undefined) return;
      pending.delete(data.id);
      if (data.error !== undefined)
        waiting.failed(new CdpCommandError(waiting.method, data.error));
      else waiting.answered(data.result ?? {});
      return;
    }
    if (typeof data.method !== 'string') return;
    const event: CdpEvent = {
      method: data.method,
      params: data.params ?? {},
      sessionId: data.sessionId,
    };
    for (const listener of listeners) listener(event);
  });

  const closed = new Promise<void>((done) => {
    socket.addEventListener('close', () => {
      for (const [id, waiting] of pending) {
        pending.delete(id);
        waiting.failed(new CdpClosedError(waiting.method));
      }
      done();
    });
  });

  return {
    send(method, params = {}, sessionId) {
      const id = nextId;
      nextId += 1;
      return new Promise((answered, failed) => {
        if (socket.readyState !== WebSocket.OPEN) {
          failed(new CdpClosedError(method));
          return;
        }
        pending.set(id, { method, answered, failed });
        socket.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId === undefined ? {} : { sessionId }),
          }),
        );
      });
    },
    onEvent(listener) {
      listeners.push(listener);
    },
    closed,
    close() {
      socket.close();
    },
  };
}

/**
 * Resolves on the next event with one of these methods on this session, and
 * rejects with `CdpClosedError` if the connection closes first: a browser
 * that went away sends nothing more. With `withinMs`, resolves `undefined`
 * when none has come by then.
 */
export function nextEvent(
  cdp: CdpConnection,
  methods: readonly string[],
  sessionId: string | undefined,
  options: { readonly withinMs?: number } = {},
): Promise<CdpEvent | undefined> {
  return new Promise((arrived, failed) => {
    let done = false;
    const timer =
      options.withinMs === undefined
        ? undefined
        : setTimeout(() => {
            if (done) return;
            done = true;
            arrived(undefined);
          }, options.withinMs);
    cdp.onEvent((event) => {
      if (
        done ||
        !methods.includes(event.method) ||
        event.sessionId !== sessionId
      )
        return;
      done = true;
      clearTimeout(timer);
      arrived(event);
    });
    void cdp.closed.then(() => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      failed(new CdpClosedError(methods.join(' or ')));
    });
  });
}

/** One accessibility node as the persona reads it (runtime LLD 3.3). */
export interface PageNode {
  readonly n: number;
  readonly role: string;
  readonly name: string;
  readonly value?: string;
}

/** The flattened tree, and each number's DOM node for acting on it. */
export interface FlatPage {
  readonly url: string;
  readonly nodes: readonly PageNode[];
  readonly backendIds: ReadonlyMap<number, number>;
}

interface AxValue {
  readonly value?: unknown;
}
interface AxNode {
  readonly ignored?: boolean;
  readonly role?: AxValue;
  readonly name?: AxValue;
  readonly value?: AxValue;
  readonly backendDOMNodeId?: number;
}

/**
 * `Accessibility.getFullAXTree`'s nodes, flattened, numbered from 1 in tree
 * order: every node not ignored that has a role, its name, and its value
 * when it has one. A password field's value is never read into the page:
 * Chromium reports it masked, and the persona never needs it.
 */
export function flattenTree(url: string, nodes: readonly AxNode[]): FlatPage {
  const flat: PageNode[] = [];
  const backendIds = new Map<number, number>();
  for (const node of nodes) {
    if (node.ignored === true) continue;
    const role = node.role?.value;
    if (typeof role !== 'string' || role === 'none' || role === 'generic')
      continue;
    const n = flat.length + 1;
    const name = typeof node.name?.value === 'string' ? node.name.value : '';
    const value = node.value?.value;
    flat.push({
      n,
      role,
      name,
      ...(typeof value === 'string' && value !== '' ? { value } : {}),
    });
    if (node.backendDOMNodeId !== undefined)
      backendIds.set(n, node.backendDOMNodeId);
  }
  return { url, nodes: flat, backendIds };
}

/** The persona named a node the page does not have. */
export class UnknownNodeError extends Error {
  constructor(n: unknown) {
    super(
      `the persona named node ${JSON.stringify(n)}, which the page does not have`,
    );
    this.name = 'UnknownNodeError';
  }
}

/** The tab's URL and its flattened accessibility tree. */
export async function readPage(
  cdp: CdpConnection,
  sessionId: string,
): Promise<FlatPage> {
  // The URL from the target, not from the page: nothing is run in the tab
  // the agent is using (runtime LLD 6.2).
  const [{ targetInfo }, tree] = await Promise.all([
    cdp.send('Target.getTargetInfo', {}, sessionId),
    cdp.send('Accessibility.getFullAXTree', {}, sessionId),
  ]);
  // Both are Chromium's own shapes: a target always has its URL, and the tree
  // always has its `nodes`.
  const { url } = targetInfo as { url: string };
  return flattenTree(url, tree.nodes as readonly AxNode[]);
}

/** The node the persona named by its number, and the DOM node behind it. */
export function nodeOf(
  page: FlatPage,
  n: unknown,
): { readonly node: PageNode; readonly backendId: number } {
  const node = page.nodes.find((each) => each.n === n);
  const backendId =
    node === undefined ? undefined : page.backendIds.get(node.n);
  if (node === undefined || backendId === undefined) {
    throw new UnknownNodeError(n);
  }
  return { node, backendId };
}

/**
 * Types `text` into a field in place of what it holds: a page that prefills
 * a field would otherwise keep its text beside ours.
 */
export async function replaceText(
  cdp: CdpConnection,
  sessionId: string,
  backendNodeId: number,
  text: string,
): Promise<void> {
  await cdp.send('DOM.focus', { backendNodeId }, sessionId);
  const { object } = (await cdp.send(
    'DOM.resolveNode',
    { backendNodeId },
    sessionId,
  )) as { object: { objectId: string } };
  await cdp.send(
    'Runtime.callFunctionOn',
    {
      objectId: object.objectId,
      functionDeclaration: 'function () { this.select(); }',
    },
    sessionId,
  );
  await cdp.send('Input.insertText', { text }, sessionId);
}

/** A click at the middle of a node's box, as a person's would land. */
export async function click(
  cdp: CdpConnection,
  sessionId: string,
  backendNodeId: number,
): Promise<void> {
  await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, sessionId);
  // The content quad: four corners, clockwise from the top left.
  const { model } = (await cdp.send(
    'DOM.getBoxModel',
    { backendNodeId },
    sessionId,
  )) as {
    model: {
      content: readonly [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    };
  };
  const [x1, y1, , , x3, y3] = model.content;
  const x = (x1 + x3) / 2;
  const y = (y1 + y3) / 2;
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type, x, y, button: 'left', clickCount: 1 },
      sessionId,
    );
  }
}
