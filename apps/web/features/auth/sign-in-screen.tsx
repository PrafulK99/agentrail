import { PasswordEntry } from './password-entry';

export function SignInScreen(props: { returnTo: string; configured: boolean }) {
  return <PasswordEntry {...props} variant="login" />;
}
