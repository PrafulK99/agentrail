# Session provenance rollout

An authenticated server or edge source can report whether a session came
from a returned cookie, a freshly minted cookie, an MCP server, a CLI, or an
OAuth consent. An omitted source carries no such evidence. Public browser
events cannot assert provenance.

1. Deploy readers that accept optional `session.source` everywhere, including
   raw workers, linking jobs and replay readers. Leave
   `JOURNEY_SESSION_SOURCE_ENABLED` off on all API roles. The recorder and
   collector continue writing the previous session shape, even if a newer
   SDK sends provenance.
2. Enable `JOURNEY_SESSION_SOURCE_ENABLED=true` on web and ingest. Verify an
   authenticated call reaches the worker and storage with its source intact.
   Older SDKs may continue omitting the field.
3. To stop writing provenance, turn the setting off. Retain compatible readers
   until queued calls, retries and stored records carrying the field have
   expired. Switching the setting does not rewrite existing records.

The recorder scopes authenticated MCP sessions by principal and day.
Anonymous requests need a server-issued or verified session id. An echoed
header alone is insufficient.
