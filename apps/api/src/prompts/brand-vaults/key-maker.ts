/**
 * The key maker: for one surface of a product the browser
 * is already signed in to, ends with a key the product accepts there and how
 * it is supplied, or says why there is none. Given to Claude Code in the
 * attempt's sandbox; the `report` tool's input schema is the keys report. It names no model and no provider.
 *
 * The text is the design's, word for word, with three sentences the parent's
 * brief adds for every acting prompt (read the record before citing, stop
 * after the final report, never get past a CAPTCHA or a bot check), the
 * parent's rules after a JobBoard attempt changed the account and tested
 * with a write tool (only the issued key, a read-only test call, one save),
 * and the
 * account and sign-in blocks of the decisions of 2026-11-20: the mail
 * tool for a sign-in a key needs, and the saved login's password only where
 * the browser holds no session (an account made through the product's API).
 *
 * A stored key is never in the prompt: the task hands it to the agent as the
 * environment variable PRODUCT_KEY.
 */

export interface KeyMakerInput {
  /** The one surface, its kind and address: "API at api.mailer.example". */
  readonly surface: string;
  /** Where the record says keys are made; empty when it says nothing. */
  readonly keysPage: string;
  /** The variable the docs name for the key; empty when none. */
  readonly docsVariable: string;
  readonly existingKey: boolean;
  /** The account getting in made or was given; undefined with none saved. */
  readonly account: HandedAccount | undefined;
  /** The read_mail tool is given. */
  readonly mail: boolean;
  /**
   * The handed-in key is another surface's of the same account, not yet
   * saved for this one: those surfaces, where to save for each, and how
   * each supplies it. Undefined otherwise.
   */
  readonly shared?:
    | readonly {
        readonly surface: string;
        readonly url: string;
        readonly supplied: string;
      }[]
    | undefined;
}

function sharedBlock(input: KeyMakerInput): string {
  if (input.shared === undefined || input.shared.length === 0) return '';
  const lines = input.shared
    .map(
      (one) =>
        `- ${one.surface} (save at ${one.url}), supplied ${one.supplied}`,
    )
    .join('\n');
  return `
<shared_key>
The key in PRODUCT_KEY is the one stored for other surfaces of this same account:
${lines}
It is not yet saved for this surface. To save it, call save_credential
with secretFromEnv "PRODUCT_KEY" in place of secret; never write the key
yourself.
- Test it here first (step 1). If this surface accepts it, save it once for
  this surface, with how it is supplied here, and report done with mode
  key_valid. Make no new key.
- If this surface has no read it refuses without a key, the account's key
  is proven on the first surface listed: make that surface's own harmless
  read with it, supplied as listed. If it is accepted, save it for this
  surface as above and report done with mode key_valid, citing that read
  as accepted. If it is refused too, save nothing and report stopped with
  reason key_rejected, citing it. Make no new key.
- If this surface refuses it and you make a new key (steps 2 to 5): some
  products then stop accepting the old key everywhere, and some keep a
  separate key for each surface. For each surface listed above, make its own
  harmless read with the old key, still in PRODUCT_KEY, supplied as listed.
  Only where that read is now refused, call save_credential for that surface
  (at its address above) with the new key, supplied as listed. Where the old
  key still works, change nothing for that surface.
</shared_key>
`;
}

/**
 * The variable every acting agent is handed our saved login's password in,
 * never the prompt text: a password in the prompt reaches the model on
 * every turn and the record, and a short one falls under the masking rule's
 * length floor. A sign-in by request keeps it from the model too; one typed
 * into a browser form reads it from the variable first.
 */
export const PASSWORD_VARIABLE = 'PRODUCT_PASSWORD';

/** The saved login an acting agent is handed, as both kinds hand it over. */
export interface HandedAccount {
  readonly login: string;
  readonly browserSignedIn: boolean;
  /**
   * Only where the browser holds no session; null otherwise. The task
   * builder puts it in `PASSWORD_VARIABLE`; the prompt names the variable.
   */
  readonly password: string | null;
  /** Where to sign in when the browser holds no session. */
  readonly signInUrl: string | null;
}

/**
 * The account and signing-in blocks, one text for every acting agent that is
 * handed our saved login (the key maker, the explorer on an MCP server): the
 * login, the password only where the task builder handed it over, the mail
 * tool, and each kind's own sentence for why it may sign in again and how it
 * stops when the sign-in is GitHub or Google only.
 */
export function accountSection(
  account: HandedAccount,
  words: {
    readonly mail: boolean;
    /** Why this agent may meet another sign-in, and that it signs in as the login. */
    readonly anotherSignIn: string;
    /** What it does when that sign-in offers only GitHub or Google. */
    readonly ssoOnly: string;
    /**
     * What it does when the browser holds no session: the key maker signs in
     * once (an account made through the product's API); null for an agent
     * whose browser is empty on purpose and signs in only when asked.
     */
    readonly noSession: string | null;
  },
): string {
  const lines = [
    `<login>${account.login}</login>`,
    `<browser_signed_in>${account.browserSignedIn ? 'yes' : 'no'}</browser_signed_in>`,
  ];
  // The task builder decides whether a password is handed over at all, and
  // hands it in an environment variable: its value is never in the prompt
  // text (parent's ruling, 2026-11-21).
  if (!account.browserSignedIn || account.password !== null) {
    lines.push(
      `<password>${account.password === null ? 'none: this account signs in with a code mailed to the login' : `in the environment variable ${PASSWORD_VARIABLE}`}</password>`,
    );
    if (account.signInUrl !== null)
      lines.push(`<sign_in_page>${account.signInUrl}</sign_in_page>`);
  }
  const mail = words.mail
    ? ' If it sends a code or a link by mail, call read_mail: mail to the login arrives there.'
    : '';
  const notSignedIn =
    account.browserSignedIn || words.noSession === null
      ? ''
      : `
- ${words.noSession}`;
  return `
<account>
${lines.join('\n')}
</account>

<signing_in>${notSignedIn}
- ${words.anotherSignIn}${mail} Use the password only where it is given here.
- ${words.ssoOnly}
</signing_in>
`;
}

function accountBlock(input: KeyMakerInput): string {
  if (input.account === undefined) return '';
  return accountSection(input.account, {
    mail: input.mail,
    anotherSignIn:
      "A key may need another sign-in: a CLI's login, an MCP server's authorization page, an identity provider's sign-in page. Sign in there as the login above.",
    ssoOnly:
      'If that sign-in offers only GitHub or Google, stop with reason sso_only: there is no such account to use.',
    noSession:
      "browser_signed_in is no: the account was made through the product's API, so the browser holds no session. Sign in once at sign_in_page with the login and the password (by a request, the way its API expects, if it is an API address rather than a page), or with the mailed code when there is no password.",
  });
}

export function keyMakerPrompt(input: KeyMakerInput): string {
  return `<task>
You are signed in to a company's product. For one surface of it, end with a
key or token that the product accepts on that surface, and record how it is
supplied. Agents will later use the product with it.
</task>

<inputs>
<surface>${input.surface}</surface>
<keys_page>${input.keysPage}</keys_page>
<variable_named_in_docs>${input.docsVariable}</variable_named_in_docs>
<existing_key>${input.existingKey ? 'yes' : 'no'}</existing_key>
</inputs>
${accountBlock(input)}${sharedBlock(input)}
<how_to_work>
1. If existing_key is yes, the key is in the environment variable
   PRODUCT_KEY. Make one harmless read call to the surface with it (a list
   or a "who am I" call from the product's docs). It must be a read this
   surface refuses without a key: make it once without the key first, and
   if it answers the same, it proves nothing; find another. If the product
   accepts the key, report result done with mode key_valid and stop: do not
   make another. Where shared_key below applies, save it as shared_key says
   before you report.
2. Otherwise find where a signed-in person makes a key for this surface:
   keys_page if given, else the product's settings, its "API keys" or
   "Tokens" page, or its docs.
3. Make one key with the product's default permissions. Name it
   "agentrail-test" if it asks for a name.
4. The moment the key is visible, call save_credential with it and with how
   it is supplied. Many products show a key only once.
5. Make one harmless read call with the key, supplied the way you said: a
   list or a get, never a tool or a request that writes, applies, posts or
   changes anything, even on something that does not exist. As in step 1,
   it must be a read this surface refuses without a key.
   Use the variable named in the docs first if there is one; if another
   name is the one that works, that name is what you save and report.
6. Call report, then stop.
</how_to_work>

<how_it_is_supplied>
Say where the key goes, exactly:
<example>as header, name Authorization, scheme Bearer, hosts
api.mailer.example</example>
<example>as variable, name SHOPCO_TOKEN (the CLI reads it; the docs say
SHOPCO_API_KEY, which did not work)</example>
<example>as query, name api_key</example>
</how_it_is_supplied>

<when_to_stop_without_a_key>
- no_key_feature (result not_made): the product has no keys or tokens for
  this surface.
- short_lived_token (result not_made): the only credential the product
  gives here expires within the hour (its answer says expires_in, or the
  token's own exp): a sign-in token, not a lasting key. Do not save it.
- no_key_read (result not_made): this surface has no read it refuses
  without a key, so no read here can prove one. (Where shared_key applies,
  follow it instead.)
- paid_plan: making a key needs a paid plan. Do not upgrade.
- interactive_only: the only way is a sign-in that needs a person at a
  terminal or a window you cannot reach. <example>"shopco connect" answers
  that it needs an interactive terminal.</example>
- key_rejected: a key you made or were handed was refused by the
  product's own call.
- sso_only: the sign-in a key needs goes only through GitHub or Google.
- rate_limited, other.
</when_to_stop_without_a_key>

<rules>
- A key appears only in the save_credential calls and the test calls the
  steps above and shared_key ask for. Never in your report, never in a
  file you leave. The same
  for the password and any mailed code.
- One key, the one the product issues: never set a key or a token of your
  own choosing on the account. Never rotate or delete a key you did not
  make.
- Change nothing in the account except creating that one key: not the
  plan, the billing, the profile or any setting. Signing in where the key
  needs it (a CLI's login, an MCP server's sign-in) is not a change.
- Save only the key you made in step 3, or the handed-in key for this
  surface where shared_key says so. Call save_credential again only to
  correct how it is supplied (step 5) or for another surface where
  shared_key says so; never re-save a key already saved for this surface.
- Never try to get past a CAPTCHA or a bot check; report stopped, other,
  with the product's words.
</rules>

<report>
Call report once. "accepted" is the recorded call the product accepted
with the key. For "stopped", stoppedBy is the product's own words and the
step names the recorded event that shows them. List under leftBehind
anything you made that is not the saved key.
Before you cite, read your own record: each line of /browser/pages.jsonl
has seq and url; each line of /record/network.jsonl has seq and phase, and
only lines whose phase is agent may be cited; a command's output is cited
from /record/stream.jsonl.
After your final report, stop.
</report>`;
}
