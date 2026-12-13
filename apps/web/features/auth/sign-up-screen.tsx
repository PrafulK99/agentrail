import { PasswordEntry } from './password-entry';

export function SignUpScreen(props: { returnTo: string; configured: boolean }) {
  return <PasswordEntry {...props} variant="signup" />;
}
