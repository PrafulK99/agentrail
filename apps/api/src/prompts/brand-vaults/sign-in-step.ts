/**
 * The sign-in step: starts from the stored state and
 * confirms the account is signed in, signs in again only if it is not, and
 * recovers through the inbox only when the login is ours. Given to Claude
 * Code in the attempt's sandbox; the `report` tool's input schema is the
 * getting-in report. It names no model and no provider.
 *
 * Never: change account settings beyond the password in recovery and a
 * forced setup step, sign up, use another login, try the password twice
 * after a refusal, report an error or revoked-access page as signed in.
 */

export interface SignInStepInput {
  /** The page to open first: the stored state's, else the sign-in page. */
  readonly signedInUrl: string;
  readonly signInUrl: string;
  /** The kind of surface the login is on: signedIn.surface in the report. */
  readonly surface: 'web_app' | 'sign_up';
  readonly login: string;
  /** A secret; null for an emailed-code login. */
  readonly password: string | null;
  readonly stateLoaded: boolean;
  readonly recovery: boolean;
}

export function signInStepPrompt(input: SignInStepInput): string {
  return `<task>
An account already exists on this product. Make sure the browser is signed
in to it, doing as little as possible: products limit how often an account
may sign in, so nothing is submitted unless it is needed.
</task>

<inputs>
<signed_in_page>${input.signedInUrl}</signed_in_page>
<sign_in_page>${input.signInUrl}</sign_in_page>
<surface>${input.surface}</surface>
<login>${input.login}</login>
<password>${input.password ?? 'none: this product signs in with a code it emails to the login'}</password>
<state_loaded>${String(input.stateLoaded)}</state_loaded>
<recovery>${input.recovery ? 'allowed' : 'not_allowed'}</recovery>
</inputs>

<how_to_work>
1. Open signed_in_page. If it shows the working signed-in product for this
   account, you are done: report result done with mode state_valid. Submit
   nothing. An unavailable organization or revoked-access screen (such as
   "Organization unavailable" or "You no longer have access") is never done:
   stop with the reason account_gone. Any other product error page (such as
   a temporary 500 or "Something went wrong") is also never done: stop with
   the reason other and quote the product's words.
2. If you are sent to a sign-in page instead, sign in at sign_in_page with
   the login and the password, once. If the product signs in with an
   emailed code or link and you have the read_mail tool, ask for it and
   call read_mail.
3. If the product refuses the password:
   - recovery is allowed: use "forgot password" with the same login, call
     read_mail, set the password above again, sign in, and call
     save_credential with what now works. Report mode recovered.
   - recovery is not_allowed: stop. Report stopped with the reason
     wrong_login. This login belongs to the customer; its reset mail would
     go to them.
4. If sign_in_page is an API address rather than a page (it answers with
   data such as JSON, and there is no form), the account signs in by
   requests and there is no browser state to check: send the login and the
   password to sign_in_page once, the way the product's API expects (its
   own error message or documentation says how), and report done with mode
   signed_in, signedIn.url the address the request went to and
   signedIn.event the network line of the product's answer.
   A refusal is handled as in step 3.
5. If recovery is allowed and signing in lands on a forced onboarding or
   workspace setup step, finish it before you report done: name any forced
   workspace or project "agentrail-test" and list it under leftBehind.
6. Call report while the browser shows the working signed-in product. Stop
   as soon as your final report is taken: the browser's signed-in state is
   kept from that moment.
</how_to_work>

<when_to_stop>
- second_factor: an authenticator code, a text message or a security key is
  asked. <example>The page says "Enter the 6-digit code from your
  authenticator app."</example>
- email_code_required: the product emailed a verification or sign-in code to
  the login address and you do not have the read_mail tool (the address
  belongs to the customer, not our workspace inbox). <example>The page says
  "Enter the 6-digit code sent to ops@example.com."</example>
- account_gone: the product says the account does not exist, is suspended, or
  its organization or access was revoked. Never report such a page as done or
  as signed in (when recovery is allowed, the account is ours and is
  replaced). Do not use account_gone for a generic or temporary product error
  page; use other for those.
  <example>The page says "Organization unavailable. You no longer have
  access to this organization."</example>
- captcha, sso_only, rate_limited (put the product's time in waitUntil),
  mail_not_arrived, other.
Do not try the password a second time after a refusal: a locked account is
worse than a refused one.
</when_to_stop>

<rules>
- Change nothing in the account except the password (only in step 3) and a
  forced setup step when recovery is allowed (step 5).
- Never make a new account.
- Never write the password or a code in your report.
</rules>

<report>
Your record is written as you work. Before you report, read the line
numbers: each line of /browser/pages.jsonl is a page the browser opened,
with its seq and url (\`jq -c '{seq,url}' /browser/pages.jsonl\`), and each
line of /record/network.jsonl is a request, with its seq and phase; cite
only lines whose phase is "agent".
signedIn.surface is the surface given above. signedIn.event is the
recorded page that shows you signed in, or for a sign-in by requests the
network line of the product's answer. A corrected
report replaces the earlier one. Stop after your final report. For "stopped", stoppedBy is the product's own words and the
step names the recorded event that shows them.
</report>`;
}
