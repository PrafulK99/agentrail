import {
  EmailProviderUnavailableError,
  EmailRejectedError,
  type Email,
  type EmailSender,
} from '../../ports/email-sender.js';

/**
 * Email through Customer.io's Transactional API, with `fetch`, as Customer.io
 * documents for backend sends. The template is the transactional message
 * whose Trigger Name is `email.template`; the person is identified by their
 * email address.
 *
 * Never retried here: the notification job retries an unavailable answer.
 * The send has no idempotency key, so a 5xx or a timeout that follows a send
 * Customer.io had already accepted delivers the email twice on retry. That
 * is accepted: a rare second copy costs less than a lost email.
 */

export interface CustomerIoAdapterConfig {
  readonly apiKey: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to point at a local server in tests; unset in every real use. */
  readonly baseUrl?: string;
}

const API = 'https://api.customer.io/';

export function createCustomerIoEmailSender(
  config: CustomerIoAdapterConfig,
): EmailSender {
  return {
    async send(email: Email) {
      let response: Response;
      try {
        response = await fetch(
          new URL('v1/send/email', config.baseUrl ?? API),
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              transactional_message_id: email.template,
              to: email.to,
              identifiers: { email: email.to },
              message_data: email.data,
              // The auth templates are set the same way; saying it on each
              // sensitive send keeps a code or reset token out of Customer.io's
              // delivery log and its click-tracking redirects even where a
              // template forgot, and reaches a person who unsubscribed.
              ...(email.sensitive
                ? {
                    disable_message_retention: true,
                    tracked: false,
                    send_to_unsubscribed: true,
                  }
                : {}),
            }),
            signal: AbortSignal.timeout(config.requestTimeoutMs),
          },
        );
      } catch (error) {
        throw new EmailProviderUnavailableError(
          `Sending the ${email.template} email failed: the request to Customer.io did not complete`,
          { cause: error },
        );
      }
      // Nothing in the answer is read: a 2xx is accepted, and a failure is
      // named by its status. Releasing the body frees the connection.
      await response.body?.cancel();
      if (response.ok) return;
      // 429 and 5xx are Customer.io busy or broken, worth sending again; any
      // other status describes this email, which would fail the same way. The
      // message names the template, so a missing one is found from the error;
      // it never holds the address or Customer.io's own text, because
      // Customer.io's error text can repeat what the request sent.
      const message = `Sending the ${email.template} email failed: Customer.io answered HTTP ${String(response.status)}`;
      if (response.status === 429 || response.status >= 500) {
        throw new EmailProviderUnavailableError(message, {
          status: response.status,
        });
      }
      throw new EmailRejectedError(message, { status: response.status });
    },
  };
}
