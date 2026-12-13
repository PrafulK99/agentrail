import { z } from 'zod';

/**
 * The event that tells the team a new person signed up: published once,
 * after the bootstrap that created their account commits. Strict and
 * versioned, checked with `safeParse` by the function that reads it.
 */
export const SIGNUP_CREATED = 'identity/signup.created';

export const signupCreatedSchema = z
  .object({
    schemaVersion: z.literal(1),
    userId: z.uuid(),
    email: z.email(),
  })
  .strict();

export type SignupCreated = z.infer<typeof signupCreatedSchema>;

export interface SignupCreatedEvent {
  readonly name: typeof SIGNUP_CREATED;
  readonly id: string;
  readonly data: SignupCreated;
}

/**
 * Keyed by the new account: Inngest drops a second event with the same id,
 * so one account's function runs once however many times it is published.
 */
export function signupCreatedEvent(account: {
  readonly userId: string;
  readonly email: string;
}): SignupCreatedEvent {
  return {
    name: SIGNUP_CREATED,
    id: `signup:${account.userId}`,
    data: { schemaVersion: 1, userId: account.userId, email: account.email },
  };
}

export interface SignupPublisher {
  publish(event: SignupCreatedEvent): Promise<void>;
}
