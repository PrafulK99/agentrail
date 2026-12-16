/** Outcomes a credential action can return. Success navigates instead. */
export type AuthRejection =
  | 'invitation-required'
  | 'invalid'
  | 'exists'
  | 'rate-limited'
  | 'unsupported'
  | 'unconfigured'
  | 'expired'
  | 'too-short'
  | 'weak-password'
  | 'method-required';

export type AuthCodeChallenge = {
  status: 'code';
  email: string;
  purpose: 'magic' | 'verify-email';
  pendingToken?: string;
};

export type AuthResult =
  | AuthCodeChallenge
  | { status: 'rejected'; reason: AuthRejection }
  | { status: 'reset-sent' }
  | { status: 'verified' }
  | { status: 'verification-sent'; email: string };

/** Providers can ask for different signup and verification inputs. */
export interface WebAuthCredentials<Signup, Verify, Resend> {
  signInWithPassword(input: {
    email: string;
    password: string;
    returnTo: string;
  }): Promise<AuthResult>;
  startSignUp(input: Signup): Promise<AuthResult>;
  verifyEmail(input: Verify): Promise<AuthResult>;
  resendVerification(input: Resend): Promise<AuthResult>;
  sendPasswordReset(input: { email: string }): Promise<AuthResult>;
  resetPassword(input: { password: string }): Promise<AuthResult>;
}
