import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AuthFrame } from './auth-frame';
import { SignUpScreen } from './sign-up-screen';

vi.mock('./golden-hour-meadow/meadow-scene', () => ({
  MeadowScene: () => null,
}));

vi.mock('../../lib/auth/credentials', () => ({
  resendVerification: vi.fn(),
  sendPasswordReset: vi.fn(),
  signInWithPassword: vi.fn(),
  startSignUp: vi.fn(),
}));

// Fails if local-auth pages start advertising Cloud's legal or support links.
it('renders the local sign-up form without Cloud legal or support branding', () => {
  const page = renderToStaticMarkup(
    <AuthFrame>
      <SignUpScreen returnTo="/" configured={true} />
    </AuthFrame>,
  );
  expect(page).toContain('Create account');
  expect(page).not.toContain('Aeternus Inc.');
  expect(page).not.toMatch(
    /href="https:\/\/www\.agentrail\.co\/(terms|privacy|contact)"/,
  );
});
