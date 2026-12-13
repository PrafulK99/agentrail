# AgentMail responses (sanitized captures)

- Provider: AgentMail, API `v0` (`https://api.agentmail.to`).
- Captured: 2026-11-20, read-only, on our own AgentMail test inbox
  (capture approved): one `GET
/v0/inboxes/{inbox}/messages?after=…&limit=100&include_spam=true&include_unauthenticated=true`
  and one `GET /v0/inboxes/{inbox}/messages/{message_id}` for each of its two
  messages. No send, no delete.
- Files: `list-messages.json` (the list), `message-1.json` and
  `message-2.json` (the two messages, newest first as listed).
- Kept as captured: every key and its nesting, `labels`, `timestamp`,
  `created_at`, `updated_at`, `size`, `count`, `limit`, the SPF/DKIM/DMARC
  verdicts, the RFC 8058 `List-Unsubscribe-Post` literal, and AgentMail's own
  public domain `agentmail.to`.
- Replaced (synthetic): every id (`organization_id`, `pod_id`, `thread_id`,
  `message_id`, `smtp_id`), the inbox (now `agentrail-test@agentmail.to`),
  the recipient (now a `+` address on it, as every workspace's is), the
  sender, subject, preview, unsubscribe URL, SPF/DMARC domains, and every
  body (`text`, `html`, `extracted_*`, now one synthetic sentence and a
  confirmation link).
- Leak audit at capture: no string value of the raw responses longer than six
  characters survives except the two kept literals above; no address, URL or
  token-like piece survives. The raw responses were never committed or shown.
