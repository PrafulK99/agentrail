import type { AuthRejection } from '../../lib/auth/credential-result';
import { authCopy } from './copy';

export function rejectionMessage(
  reason: AuthRejection,
  field: 'password' | 'code' | 'signup',
) {
  if (reason === 'invalid' && field === 'code') return authCopy.code.invalid;
  if (reason === 'invalid' && field === 'signup')
    return authCopy.signup.invalid;
  if (reason === 'invalid') return authCopy.login.invalid;
  if (reason === 'invitation-required')
    return authCopy.signup.invitationRequired;
  if (reason === 'exists') return authCopy.signup.exists;
  if (reason === 'rate-limited') return authCopy.rejected.rateLimited;
  if (reason === 'unsupported') return authCopy.rejected.unsupported;
  if (reason === 'method-required') return authCopy.rejected.methodRequired;
  if (reason === 'unconfigured') return authCopy.unavailable;
  if (reason === 'too-short') return authCopy.reset.short;
  if (reason === 'weak-password') return authCopy.reset.weak;
  if (field === 'code') return authCopy.code.expired;
  return authCopy.reset.invalid;
}
