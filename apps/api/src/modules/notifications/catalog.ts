import {
  AGENT_READINESS_SCAN_ENDINGS,
  READINESS_GRADES,
} from '@agentrail/contracts';
import { z } from 'zod';

/**
 * Every notification type, defined once: the channels it goes to and the
 * data its message needs. A type's email template in Customer.io is the
 * transactional message whose Trigger Name is the type, in every workspace,
 * so the catalog holds nothing provider-specific.
 */

export const NOTIFICATION_CHANNELS = ['email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

interface NotificationDefinition {
  readonly channels: readonly NotificationChannel[];
  readonly data: z.ZodType<Readonly<Record<string, unknown>>>;
}

export const notificationCatalog = {
  /**
   * No data. Sent by `support:notification-check` to prove an environment's
   * key, sender and sending domain through the whole path.
   */
  notification_check: {
    channels: ['email'],
    data: z.strictObject({}),
  },
  /**
   * A visitor's scan from the leaderboard ended, however it ended.
   * `domain` is the company's page, which the template links to; `score`
   * and `grade` are set when it ended `finished`; `cause` is our own
   * sentence of how it ended.
   */
  leaderboard_scan_completed: {
    channels: ['email'],
    data: z.strictObject({
      domain: z.string().min(1),
      ending: z.enum(AGENT_READINESS_SCAN_ENDINGS),
      score: z.number().int().min(0).max(100).nullable(),
      grade: z.enum(READINESS_GRADES).nullable(),
      cause: z.string().min(1).nullable(),
    }),
  },
  /**
   * An operator approved this person's invite request, so they may now
   * create an organization. No data: the template links to the web app of
   * its own environment, each environment having its own workspace.
   */
  invite_request_approved: {
    channels: ['email'],
    data: z.strictObject({}),
  },
  /**
   * Someone was invited to join an organization, or invited again. Sent only
   * where the API emails invitations itself (`AUTH_EMAIL_SENDER=customerio`);
   * otherwise WorkOS does. `acceptance_url` is WorkOS's link that accepts the
   * invitation, and carries its token.
   */
  organization_invitation: {
    channels: ['email'],
    data: z.strictObject({
      acceptance_url: z.url(),
      organization_name: z.string().min(1),
      inviter_email: z.email(),
    }),
  },
  /**
   * A research run a person started (onboarding's first fill, or an Admin's
   * Research again) published a vault version and workflow generation
   * finished for it (decided 2026-11-07). Sent to each active Admin. The template carries no links yet:
   * they come with the Brand Vault, workflows and scenarios pages.
   */
  setup_finished: {
    channels: ['email'],
    data: z.strictObject({ workspace_name: z.string().min(1) }),
  },
  /**
   * A plugin's daily re-check found its MCP server, or that server's tools,
   * no longer as its live submission kit version was written for. Sent to each active
   * Admin, once per change set and live version. `server_from` and
   * `server_to` are the server the live version was written for and the one
   * the check read, when the plugin moved servers, and null otherwise; a
   * move is a change even when the tools are the same. Each list holds tool
   * names; `changed` is a tool whose title, description, hints or input
   * schema changed.
   */
  plugin_live_tools_changed: {
    channels: ['email'],
    data: z.strictObject({
      workspace_name: z.string().min(1),
      plugin_name: z.string().min(1),
      server_from: z.string().min(1).nullable(),
      server_to: z.string().min(1).nullable(),
      added: z.array(z.string()),
      removed: z.array(z.string()),
      changed: z.array(z.string()),
    }),
  },
  /**
   * The new stops one alerts pass found, in one email: each a step of one of the
   * workspace's jobs where agents were refused or did not continue, or a new
   * group outside known jobs. Sent to each active Admin whose journey-alert
   * emails are on. `subject` and `heading` are written for the number of
   * stops; each stop carries its own words, its numbers so far (no period),
   * and its replay. The template links to each stop and job by the ids, and
   * to the person's email switch.
   */
  journey_alert_first: {
    channels: ['email'],
    data: z.strictObject({
      workspace_name: z.string().min(1),
      workspace_id: z.uuid(),
      subject: z.string().min(1),
      heading: z.string().min(1),
      stops: z
        .array(
          z.strictObject({
            stop_id: z.uuid(),
            kind: z.enum(['job', 'outside']),
            workflow_id: z.uuid().nullable(),
            /** `Send a first email: 3 agents refused at "Send the email"`, or `API: 4 agents got not found (404) on api.mailer.example`. */
            title: z.string().min(1),
            /** What the product answered (`The API rejected it as invalid (422).`), or what a did-not-continue stop's agents did after its step; null outside known jobs. */
            answer_text: z.string().min(1).nullable(),
            first_seen: z.string().min(1),
            stopped: z.number().int().min(1),
            /** The job's numbers so far: `41 counted · 36 finished · 3 refused at …`; null outside known jobs. */
            so_far_text: z.string().min(1).nullable(),
            stopped_agents_text: z.string(),
            /** The agents that finished the job; null outside known jobs. */
            finished_agents_text: z.string().nullable(),
            proven: z.number().int().min(0),
            inferred: z.number().int().min(0),
            /** A job stop's most recent journey with its last three steps; null outside known jobs. */
            recent_journey: z
              .strictObject({
                journey_id: z.string().min(1),
                agent: z.string().min(1).nullable(),
                steps: z.array(z.strictObject({ text: z.string().min(1) })),
              })
              .nullable(),
            replay_text: z.string().min(1),
          }),
        )
        .min(1),
    }),
  },
  /**
   * The daily summary at 10:00 Pacific: every job whose numbers changed
   * against the day before, and every outside group whose count changed, counted by when the pass stored each journey (decision 8).
   * Sent to each active Admin whose journey-alert emails are on, only when
   * something changed. The same type, with its own `subject` and `heading`,
   * lists once the stops a workspace's first alerts pass found, over their
   * last 30 days. Each job's `headline` leaves waiting on sign-in out; a
   * sign-in line is its own line (`kind: waiting_on_sign_in`).
   */
  journey_alert_summary: {
    channels: ['email'],
    data: z.strictObject({
      workspace_name: z.string().min(1),
      workspace_id: z.uuid(),
      subject: z.string().min(1),
      /** "Where agents stopped in the last 24 hours", or "Agents already stop at these steps" ("…outside your known jobs" with outside groups alone). */
      heading: z.string().min(1),
      window_text: z.string().min(1),
      jobs: z.array(
        z.strictObject({
          workflow_id: z.uuid(),
          title: z.string().min(1),
          /** `12 of 41 agents stopped (up from 2)`. */
          headline: z.string().min(1),
          counted: z.number().int().min(0),
          stopped: z.number().int().min(0),
          previous_stopped: z.number().int().min(0),
          /** `Finished: Claude Code 12, Codex 20.`; null when none finished. */
          finished_text: z.string().min(1).nullable(),
          lines: z.array(
            z.strictObject({
              stop_id: z.uuid(),
              kind: z.enum([
                'refused',
                'did_not_continue',
                'waiting_on_sign_in',
              ]),
              /** `9 refused at "Send the email": rejected it as invalid (422)`. */
              text: z.string().min(1),
              stopped: z.number().int().min(0),
              previous_stopped: z.number().int().min(0),
              agents_text: z.string(),
              /** The replay's state or explanation ("Why: …"); null while none is decided. */
              replay_text: z.string().min(1).nullable(),
            }),
          ),
        }),
      ),
      outside: z.array(
        z.strictObject({
          stop_id: z.uuid(),
          surface: z.string().min(1),
          /** `Not found (404) on api.mailer.example: 11 agents (up from 4)`. */
          text: z.string().min(1),
          stopped: z.number().int().min(0),
          previous_stopped: z.number().int().min(0),
          agents_text: z.string(),
          replay_text: z.string().min(1).nullable(),
        }),
      ),
    }),
  },
} as const satisfies Record<string, NotificationDefinition>;

export type NotificationType = keyof typeof notificationCatalog;

export const NOTIFICATION_TYPES = Object.keys(notificationCatalog) as [
  NotificationType,
  ...NotificationType[],
];

export type NotificationData<Type extends NotificationType> = z.infer<
  (typeof notificationCatalog)[Type]['data']
>;
