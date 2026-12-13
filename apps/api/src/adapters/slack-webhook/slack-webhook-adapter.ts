import {
  SignupNoticeRejectedError,
  SignupNoticeUnavailableError,
  type SignupNotice,
  type SignupNoticeSender,
} from '../../ports/signup-notice.js';

/**
 * New sign-ups, posted to a Slack channel through one of its incoming
 * webhooks, with `fetch`, as Slack documents: a JSON body whose `text` is the
 * message. The webhook's URL picks the channel and is its only credential.
 *
 * Never retried here: the job retries an unavailable answer. Slack's webhook
 * takes no idempotency key, so a 5xx or a timeout after Slack had already
 * posted posts the message twice on retry. That is accepted: a rare second
 * line costs less than a sign-up nobody saw.
 */

export interface SlackWebhookConfig {
  readonly webhookUrl: string;
  readonly requestTimeoutMs: number;
  /** Where the sign-up happened, named in the message: `prod`, `dev`, … */
  readonly environment: string;
}

/**
 * How Slack names a failed post in its answer's body: a short code such as
 * `no_service` or `channel_is_archived`. A body of any other shape (a
 * proxy's error page) is not Slack's word and is left out.
 */
const SLACK_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The characters Slack reads as markup in `text`, written as Slack asks, so
 * an address is shown as it is.
 */
function escapeForSlack(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function signupNoticeText(
  notice: SignupNotice,
  environment: string,
): string {
  return `New sign-up on Agentrail (${environment}): ${escapeForSlack(notice.email)}`;
}

export function createSlackWebhookSignupNoticeSender(
  config: SlackWebhookConfig,
): SignupNoticeSender {
  return {
    async send(notice) {
      let response: Response;
      try {
        response = await fetch(config.webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: signupNoticeText(notice, config.environment),
          }),
          signal: AbortSignal.timeout(config.requestTimeoutMs),
        });
      } catch (error) {
        throw new SignupNoticeUnavailableError(
          'Posting the sign-up to Slack failed: the request to Slack did not complete',
          { cause: error },
        );
      }
      if (response.ok) {
        // A 2xx is posted; nothing in it is read. Releasing the body frees
        // the connection.
        await response.body?.cancel();
        return;
      }
      const { status } = response;
      let said: string;
      try {
        said = (await response.text()).trim();
      } catch (error) {
        throw new SignupNoticeUnavailableError(
          "Posting the sign-up to Slack failed: Slack's answer did not arrive whole",
          { status, cause: error },
        );
      }
      // Slack's code says which repair a failure needs (a revoked webhook,
      // an archived channel), and its request id finds the call at Slack.
      // Neither repeats what was sent, so the message never holds the
      // webhook's URL or the address.
      const code = SLACK_ERROR_CODE.test(said) ? said : undefined;
      const requestId = response.headers.get('x-slack-req-id');
      const message = `Posting the sign-up to Slack failed: Slack answered HTTP ${String(status)}${code ? ` ${code}` : ''}${requestId ? ` (request ${requestId})` : ''}`;
      const options = { status, ...(code ? { code } : {}) };
      // 429 and 5xx are Slack busy or broken, worth posting again; any other
      // status means the webhook was revoked, its channel archived or the
      // body refused, which would fail the same way.
      if (status === 429 || status >= 500) {
        throw new SignupNoticeUnavailableError(message, options);
      }
      throw new SignupNoticeRejectedError(message, options);
    },
  };
}
