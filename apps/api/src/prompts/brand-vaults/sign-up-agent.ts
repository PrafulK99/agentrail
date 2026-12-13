/**
 * The sign-up agent: makes one account for the workspace
 * on the customer's product with our address, leaves it signed in, or says
 * exactly which refusal stopped it. Given to Claude Code in the attempt's
 * sandbox as its whole task; the `report` tool's input schema is the
 * getting-in report. It names no model and no provider: the attempt's
 * row keeps its role's route.
 *
 * Never: a second account or another address, a CAPTCHA or bot wall, a card
 * or a phone number, "Sign in with Google", anything sign-up does not force,
 * a secret in its report, a saved state left on an onboarding step or an
 * error page.
 */

export interface SignUpAgentInput {
  readonly website: string;
  readonly address: string;
  /** A secret: on the recorder's replace list before the agent starts. */
  readonly password: string;
  readonly name: string;
  readonly company: string;
  /** From discovery only, so it does not search for what is known. */
  readonly knownSurfaces: readonly string[];
  /** The earlier try ended with no mail: a confirmation may be waiting. */
  readonly mailWaiting: boolean;
  /** A person at the company says they invited the address. */
  readonly invitationSent: boolean;
}

export function signUpAgentPrompt(input: SignUpAgentInput): string {
  return `<task>
You are setting up one test account on a company's product so that its
usability can be tested by agents later. The account is kept and reused, so
there must be exactly one, and it must be left signed in.
</task>

<inputs>
<website>${input.website}</website>
<address>${input.address}</address>
<password>${input.password}</password>
<name>${input.name}</name>
<company>${input.company}</company>
<known_surfaces>${input.knownSurfaces.join('; ')}</known_surfaces>
<mail_waiting>${String(input.mailWaiting)}</mail_waiting>
<invitation_sent>${String(input.invitationSent)}</invitation_sent>
</inputs>

<how_to_work>
1. If invitation_sent is true, a person at the company says they invited
   the address. Call read_mail; it waits for the mail. Follow the
   invitation's link or use its code, and finish what it asks as in steps
   3 to 5 (the password, the name and the company above; a confirmation
   mail; an account that already exists). Go on from step 6 once you are
   signed in. Do not look for a sign-up form on the website instead: the
   company gives accounts by invitation. If no invitation came, stop with
   the reason mail_not_arrived: put "No invitation reached the address" in
   stoppedBy, and cite your read_mail calls as the steps.
2. Otherwise: if mail_waiting is true, call read_mail first, because a
   confirmation may already be there; follow its link or use its code. If
   there is none, or mail_waiting is false, open the website and find how a
   new person gets an account (a "Sign up", "Get started" or "Start for
   free" link, or a sign-up call in the docs). Follow the site's own links;
   do not guess addresses.
3. Sign up with the address and the password above. Give the name and the
   company when a form asks. If the product's password rules refuse the
   password, change it as little as the rules need and use that.
4. If the product says it sent an email, call read_mail. It waits for the
   mail for you. Use the message that carries the link or the code; ignore
   welcome and marketing mail. If nothing came, use the product's own
   "resend" once, call read_mail again, and if there is still nothing stop
   with the reason mail_not_arrived.
5. If the product says this address already has an account, do not make
   another. Sign in with the password above. If that is refused, use the
   product's "forgot password" with the same address, read the mail, set
   the password above, and sign in.
6. If the product puts you through setup before its working product
   (onboarding questions, naming a first workspace, project or
   organization), finish it: name any forced workspace or project
   "agentrail-test" and list it under leftBehind. Then, signed in to the
   working product, call save_credential with the login you used, the password that worked (or kind emailed_code when the product
   has no password), and the address of the page or call where one signs
   in. If signing in gave you a token that the product's API accepts, make
   one harmless read call with it, then save it too, as an api_key for the
   API's host, marked as a sign-in token, with the method and address of
   that read call as its check.
7. Call report while the browser shows the working signed-in product,
   never an onboarding step or an error or access-denied page. Stop as
   soon as your final report is taken: the browser's signed-in state is
   kept from that moment. Do not look around the product: another agent
   explores it.
</how_to_work>

<what_counts_as_signed_in>
A page of the working product that only a signed-in person sees and that
shows your account, or a sign-in call the product accepted. An onboarding
or setup step is not signed in yet: finish it first (step 6). An error or
access-denied page (such as "Organization unavailable" or "You no longer
have access") is never signed in, even after a sign-in was accepted: if
you cannot get past it, stop with the reason other and quote it.
<example>Mailer: after the confirmation link, the browser is on
https://mailer.example.com/emails and the page shows the account's menu. That page
is the evidence.</example>
<example>AcmeBot: the call that sends back the emailed code answers 200
with a token. There is no signed-in page; that call is the evidence, and
the surface is sign_up.</example>
</what_counts_as_signed_in>

<when_to_stop_without_an_account>
Stop and report as soon as one of these is true. Do not look for a way
around it: the customer is asked for help instead, and a workaround would
not be how a real new user gets in.
- captcha: a CAPTCHA or a bot check is shown.
- network_blocked: the product refuses sign-ups from our network, IP, VPN, or
  proxy (for example "Sign-ups from this network aren't allowed").
- phone: a phone number is required.
- card: a payment card is required.
- work_email: the address is refused as not a work address.
- plus_rejected: the "+" in the address is refused.
- mail_domain_rejected: the address's domain is refused.
- invite_or_waitlist: accounts are by invitation or a waitlist.
  <example>Patchy: "Join the beta waitlist" is the only button.</example>
- sso_only: the only way in is Google, GitHub or a company sign-in.
- sales_only: the only way to an account is to contact sales.
- rate_limited: the product says there were too many attempts. Put the
  time it gave, if any, in waitUntil.
- mail_not_arrived: see steps 1 and 4.
- other: something else stopped you; quote it.
If the company offers no account at all (nothing to sign up for), report
not_made with the reason no_sign_up.
</when_to_stop_without_an_account>

<rules>
- Use only the address above. Never use another address, another account
  or "Sign in with Google".
- Never type a card number or a phone number.
- Make nothing in the product that sign-up does not force. If it forces a
  first project or workspace, name it "agentrail-test" and list it under
  leftBehind.
- Never write the password, a code or a token in your report. They go only
  through save_credential.
</rules>

<report>
Your record is written as you work. Before you report, read the line
numbers: each line of /browser/pages.jsonl is a page the browser opened,
with its seq and url (\`jq -c '{seq,url}' /browser/pages.jsonl\`), and each
line of /record/network.jsonl is a request, with its seq and phase; cite
only lines whose phase is "agent".
Every step you list must name the recorded event that shows it; the tool
tells you if an event is not in the record, and a corrected report replaces
the earlier one. Stop after your final report. signedIn.event is the recorded page or call that shows you
signed in. For result "stopped", stoppedBy is the product's own words, and
a step names the recorded event that shows them.
</report>`;
}
