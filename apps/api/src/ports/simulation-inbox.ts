/**
 * Sign-up runs' mail: the address an attempt's simulated user gives a
 * product, and the newest message the product sent it.
 * Every attempt shares one inbox per environment and has its own address on
 * it, `<inbox>+<execution>@<domain>`: AgentMail delivers a `+` address to the
 * inbox before the `+`, with the whole address in the message's `to`
 * (measured 2026-11-19). The address is derived from the attempt, never
 * stored, and a retried attempt gets a new one, so it never reads the mail
 * its earlier attempt was sent.
 */

/** The newest message sent to an attempt's address, as the persona reads it. */
export interface InboxMessage {
  readonly from: string;
  readonly subject: string | null;
  readonly received: string;
  readonly text: string | null;
  readonly html: string | null;
}

/** One message as brand discovery's "read my mail" hands it to the agent. */
export interface MailMessage {
  /** AgentMail's message id: two messages can share one whole-second stamp. */
  readonly id: string;
  readonly received: string;
  readonly from: string;
  readonly subject: string;
  /** The message's text, or its HTML as text with each link kept. */
  readonly text: string;
}

export interface SimulationInbox {
  /**
   * The address an attempt gives out: `<inbox>+<id>@<domain>`, the id a sign-up
   * run's execution or, for brand discovery, the workspace (one kept account
   * per workspace).
   */
  addressOf(id: string): string;
  /**
   * Every message sent to `address` at or after `since`, oldest first;
   * possibly none. `since` is exact: a mail's own stamp (whose message the
   * caller filters by id), or a start the caller already widened. A product that sends a welcome and a confirmation together has
   * both returned, so the reader picks the one with the link or the code.
   */
  messagesSince(address: string, since: Date): Promise<MailMessage[]>;
  /**
   * The newest message sent to `address` since `since`, or undefined when
   * none has. The shared inbox is made the first time it is read: every
   * answer of a sign-up run reads it before anything is said, so it exists
   * before the address is ever given out.
   */
  newestMessage(
    address: string,
    since: Date,
  ): Promise<InboxMessage | undefined>;
  /**
   * Deletes every message sent to `address` since `since`, once its attempt
   * has ended. A message already gone, or an inbox never made, is done.
   */
  deleteMessages(address: string, since: Date): Promise<void>;
}

/**
 * AgentMail refused or failed a call. `status` is its HTTP status, `code` its
 * stable error code when it sent one (`limit_exceeded` when the account's
 * inboxes are all in use); its own words are in the message. `provider`
 * makes each (status, code) its own Sentry issue (`providerFingerprint`), so
 * a full account is told apart from a refused key or an outage.
 */
export class AgentMailError extends Error {
  override readonly name = 'AgentMailError';
  readonly provider = 'agentmail';

  constructor(
    readonly operation: string,
    readonly status: number | null,
    readonly code: string | null,
    said: string,
    options?: ErrorOptions,
  ) {
    super(`${operation} failed: AgentMail ${said}`, options);
  }
}

/** No AgentMail key is set here (allowed locally only), and a run needs its inbox. */
export class AgentMailUnavailableError extends Error {
  override readonly name = 'AgentMailUnavailableError';

  constructor() {
    super("A sign-up run's inbox was needed, and AGENTMAIL_API_KEY is not set");
  }
}
