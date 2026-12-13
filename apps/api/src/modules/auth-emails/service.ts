import type {
  IssuedAuthEmail,
  IssuedAuthEmailReader,
  VerifiedAuthEmailEvent,
} from '../../ports/auth-email.js';
import type { Email, EmailSender } from '../../ports/email-sender.js';

/**
 * Emails every code and link WorkOS issues, wherever the person asked for
 * it: the web app's sign-in, sign-up and reset screens, and WorkOS's own
 * sign-in page, which connecting an MCP host or `agentrail login` opens.
 * The code or link is read from WorkOS at the moment of sending, so it is
 * held nowhere else.
 *
 * Each template is the Customer.io transactional message whose Trigger Name
 * is the template name, in every environment's workspace.
 */
export interface AuthEmailService {
  send(
    issued: Pick<VerifiedAuthEmailEvent, 'eventType' | 'issuedId'>,
  ): Promise<{ kind: 'sent' } | { kind: 'expired' }>;
}

export function createAuthEmailService(dependencies: {
  issued: IssuedAuthEmailReader;
  emailSender: EmailSender;
  now?: () => Date;
}): AuthEmailService {
  const now = dependencies.now ?? (() => new Date());
  return {
    async send(issued) {
      const email = await dependencies.issued.readIssuedAuthEmail(issued);
      const at = now();
      // A code that expired before it could go out would only fail when
      // typed; the caller reports it instead.
      if (email.expiresAt <= at) return { kind: 'expired' };
      await dependencies.emailSender.send(authEmailOf(email, at));
      return { kind: 'sent' };
    },
  };
}

function authEmailOf(email: IssuedAuthEmail, at: Date): Email {
  // Whole minutes left, rounded up: a code read a few seconds after WorkOS
  // issued it still reads as the 10 minutes WorkOS gives it.
  const expiresInMinutes = Math.ceil(
    (email.expiresAt.getTime() - at.getTime()) / 60_000,
  );
  if (email.kind === 'password_reset') {
    return {
      template: 'auth_password_reset',
      to: email.email,
      data: {
        reset_url: email.resetUrl,
        expires_in_minutes: expiresInMinutes,
      },
      sensitive: true,
    };
  }
  return {
    template:
      email.kind === 'sign_in_code'
        ? 'auth_sign_in_code'
        : 'auth_email_verification',
    to: email.email,
    data: { code: email.code, expires_in_minutes: expiresInMinutes },
    sensitive: true,
  };
}
