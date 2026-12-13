import type { WakeRunner } from '../../simulations/work-events.js';
import {
  brandEntityKindSchema,
  type AccessReadResponse,
  type BrowserState,
  type SaveCredentialRequest,
} from '@agentrail/contracts';
import type {
  DatabaseRuntime,
  SimulationTestCredentialKind,
} from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
} from '../../../access/access-context-service.js';
import { accessContextService } from '../../../access/access-context-service.js';
import { InvariantViolationError } from '../../../errors/index.js';
import {
  AgentMailUnavailableError,
  type MailMessage,
  type SimulationInbox,
} from '../../../ports/simulation-inbox.js';
import {
  saveBrowserStateFromAttempt,
  saveCredentialFromAttempt,
} from '../../simulation-credentials/index.js';
import { ensureEntities } from '../repository.js';
import { entityIdentity, hostPathKey } from '../research/candidate.js';
import { accessStateOf } from './access-state.js';
import {
  gettingInRequestedEvent,
  type GettingInRequestedPublisher,
} from './attempt-events.js';
import { findAttempt, type AttemptScope } from './attempt-repository.js';
import {
  findSignUpAskDismissedAt,
  findSurfacesOnHost,
} from './getting-in-repository.js';
import {
  choiceOfRow,
  MAIL_SLACK_MS,
  readGettingInRecord,
  windowStartOf,
} from './getting-in-task.js';

/**
 * Getting in's reads and writes outside its function: the API halves of the
 * agent's "read my mail" and "save credential", the recorder's state save, and the customer's access read and "I've sent the
 * invite" (§6.5). Every read and write takes both scope predicates: from the
 * attempt token for the first three, from the signed-in Admin's workspace
 * for the last two.
 */
export interface GettingInService {
  readMail(
    scope: AttemptScope,
    attemptId: string,
    read: {
      /** The newest mail handed over; absent before any was. */
      readonly after: Date | undefined;
      /** Every message id handed over. */
      readonly seen: readonly string[];
    },
  ): Promise<
    | { readonly kind: 'messages'; readonly messages: MailMessage[] }
    /** Not a running getting in whose task has the mail tool. */
    | { readonly kind: 'refused' }
  >;
  saveCredential(
    scope: AttemptScope,
    attemptId: string,
    body: SaveCredentialRequest,
  ): Promise<
    | { readonly kind: 'saved'; readonly surfaceEntityId: string }
    | { readonly kind: 'held_by_customer' }
    | {
        readonly kind: 'kind_refused';
        readonly allowed: readonly SimulationTestCredentialKind[];
      }
    /** The surface's address is not a full URL, so no host keys it. */
    | { readonly kind: 'bad_url' }
    | { readonly kind: 'ended' }
  >;
  saveBrowserState(
    scope: AttemptScope,
    attemptId: string,
    body: BrowserState & { readonly surfaceEntityId: string },
  ): Promise<'stored' | 'login_changed' | 'refused'>;
  access(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<AccessReadResponse>;
  /**
   * An Admin asks getting in to run again: after a refusal, "I've sent the
   * invite"; after a failure of ours, "Try again".
   */
  startGettingIn(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<'started' | 'nothing_to_retry'>;
}

export function createGettingInService(deps: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly tokenKey: Buffer;
  /** Absent where no AgentMail key is set: getting in never runs there. */
  readonly inbox: SimulationInbox | undefined;
  readonly publisher: GettingInRequestedPublisher;
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
}): GettingInService {
  const now = deps.now ?? (() => new Date());
  const accessContext = deps.accessContext ?? accessContextService;

  const rowOf = async (scope: AttemptScope, attemptId: string) => {
    const row = await findAttempt(deps.database, scope, attemptId);
    // The token names this attempt, minted for this workspace.
    if (row === undefined)
      throw new InvariantViolationError(
        `attempt ${attemptId} is not in its workspace`,
      );
    return row;
  };

  const inboxOf = (): SimulationInbox => {
    if (deps.inbox === undefined) throw new AgentMailUnavailableError();
    return deps.inbox;
  };

  const accessOf = async (scope: AttemptScope) => {
    const [record, dismissedAt] = await Promise.all([
      readGettingInRecord(deps.database, scope),
      findSignUpAskDismissedAt(deps.database, scope),
    ]);
    return accessStateOf({
      record,
      address: deps.inbox?.addressOf(scope.workspaceId) ?? null,
      dismissedAt,
    });
  };

  const workspaceOf = async (
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<AttemptScope> => {
    const workspace = await accessContext.requireWorkspace(
      deps.database,
      accessContext.requireAdmin(context),
      workspaceId,
    );
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  };

  return {
    async readMail(scope, attemptId, read) {
      const row = await rowOf(scope, attemptId);
      if (row.ended_at !== null) return { kind: 'refused' };
      const inbox = inboxOf();
      let address = inbox.addressOf(row.workspace_id);
      let windowStart: Date;
      if (row.kind !== 'getting_in') {
        // Keys reads the mail a sign-in its key needs sends (a CLI login, an
        // MCP server's sign-in; decided 2026-11-20), and so do the
        // explorer on an MCP server it signs in to and a job attempt on a
        // CLI it logs in (parent's rulings, 2026-11-21): from just before its
        // own start, as a getting in's window opens. A CLI job attempt runs
        // in the one-at-a-time lane; an explore handed the login is opened
        // there by so that no other attempt's code falls in its window.
        windowStart = new Date(row.started_at.getTime() - MAIL_SLACK_MS);
      } else {
        const record = await readGettingInRecord(deps.database, scope);
        // The row is already running: a sign-up row keeps its mail tool, and
        // a row whose target holds a login reads as a sign-in either way.
        const chosen = choiceOfRow(row, record, address, now(), {
          canSignUp: true,
        });
        // A customer's login has no mail tool: there is nothing of theirs to read.
        if (
          chosen === undefined ||
          chosen.choice.kind === 'waiting' ||
          chosen.choice.kind === 'skipped' ||
          !chosen.choice.tools.includes('read_mail')
        )
          return { kind: 'refused' };
        if (
          chosen.choice.kind === 'sign_in' &&
          chosen.choice.mailAddress !== null
        )
          address = chosen.choice.mailAddress;
        windowStart = windowStartOf(
          { id: row.id, startedAt: row.started_at },
          chosen.rows,
        );
      }
      // Before any mail was handed over, from the attempt's own window,
      // which can start before the agent did (an invitation sent first, a
      // late confirmation); then from the newest mail handed over, leaving
      // out the ones handed over by id.
      const seen = new Set(read.seen);
      // Never before the window: an older attempt's used code stays out.
      const since =
        read.after !== undefined && read.after > windowStart
          ? read.after
          : windowStart;
      const messages = await inbox.messagesSince(address, since);
      return {
        kind: 'messages',
        messages: messages.filter((message) => !seen.has(message.id)),
      };
    },

    async saveCredential(scope, attemptId, body) {
      const row = await rowOf(scope, attemptId);
      if (row.ended_at !== null) return { kind: 'ended' };
      const kind = brandEntityKindSchema.safeParse(body.surface.kind);
      // The entity is keyed by the origin it was saved at, with no path, by the same function research keys surfaces with.
      const key = URL.canParse(body.surface.url)
        ? hostPathKey(new URL(body.surface.url).origin)
        : null;
      if (key === null) return { kind: 'bad_url' };
      // A surface kind with no Brand Vault entity (`api_via_sdk`, `other`)
      // takes no credential.
      if (!kind.success) return { kind: 'kind_refused', allowed: [] };
      const outcome = await deps.database.transaction().execute(async (tx) => {
        const at = now();
        const surfaceEntityId = await surfaceOf(tx, scope, kind.data, key, at);
        const saved = await saveCredentialFromAttempt(tx, deps.tokenKey, {
          ...scope,
          attemptId,
          surfaceEntityId,
          surfaceKind: kind.data,
          credential: {
            kind: body.kind,
            login: body.login ?? null,
            secret: body.secret ?? null,
            signInUrl: body.signInUrl ?? null,
          },
          now: at,
        });
        return saved.kind === 'saved'
          ? { kind: 'saved' as const, surfaceEntityId }
          : saved;
      });
      if (outcome.kind === 'saved') await deps.wakeRunner?.();
      return outcome;
    },

    async saveBrowserState(scope, attemptId, body) {
      const row = await rowOf(scope, attemptId);
      if (row.kind !== 'getting_in') return 'refused';
      const { surfaceEntityId, ...state } = body;
      const outcome = await deps.database.transaction().execute((tx) =>
        saveBrowserStateFromAttempt(tx, deps.tokenKey, {
          ...scope,
          attemptId,
          attemptStartedAt: row.started_at,
          surfaceEntityId,
          state,
          now: now(),
        }),
      );
      if (outcome === 'stored') await deps.wakeRunner?.();
      return outcome;
    },

    async access(context, workspaceId) {
      return accessOf(await workspaceOf(context, workspaceId));
    },

    async startGettingIn(context, workspaceId) {
      const scope = await workspaceOf(context, workspaceId);
      const access = await accessOf(scope);
      if (access.state === 'refused') {
        await deps.publisher.publish(
          // A person says they invited our address: it may sign up.
          gettingInRequestedEvent({
            ...scope,
            reason: 'invite_sent',
            canSignUp: true,
          }),
        );
        return 'started';
      }
      // The targets discovery tries, which are the ones the access read
      // speaks for (`accessTargetsOf`): the one our failure stopped among them.
      if (access.state === 'could_not_check') {
        await deps.publisher.publish(
          // A person's "Try again" after a failure of ours: it may still
          // make the first account.
          gettingInRequestedEvent({
            ...scope,
            reason: 'discovery',
            canSignUp: true,
          }),
        );
        return 'started';
      }
      return 'nothing_to_retry';
    },
  };
}

/**
 * The surface a credential is saved on: the one entity of that kind
 * research already wrote on that host (`mailer.example/login`), else the
 * host-keyed one, made now. In the credential's own transaction.
 */
async function surfaceOf(
  tx: Parameters<typeof ensureEntities>[0],
  scope: AttemptScope,
  kind: Parameters<typeof ensureEntities>[1]['entities'][number]['kind'],
  host: string,
  now: Date,
): Promise<string> {
  const onHost = await findSurfacesOnHost(tx, scope, kind, host);
  const [only] = onHost;
  if (only !== undefined && onHost.length === 1) return only.id;
  const made = await ensureEntities(tx, {
    ...scope,
    entities: [{ kind, key: host }],
    now,
  });
  const id = made.get(entityIdentity({ kind, key: host }));
  if (id === undefined)
    throw new InvariantViolationError(
      `ensureEntities returned no id for ${kind}:${host}`,
    );
  return id;
}
