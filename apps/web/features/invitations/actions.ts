'use server';
import { redirect } from 'next/navigation';
import { endSession } from '../../lib/auth/actions';
import { routes } from '../../lib/routes';
import { readInvitation } from './intent.server';
export async function invitationSignIn() {
  if (!(await readInvitation())) redirect(routes.acceptInvitation);
  redirect(routes.login);
}
export async function invitationSignUp() {
  if (!(await readInvitation())) redirect(routes.acceptInvitation);
  redirect(routes.signup);
}
export async function invitationChangeAccount() {
  if (!(await readInvitation())) redirect(routes.acceptInvitation);
  await endSession();
}
