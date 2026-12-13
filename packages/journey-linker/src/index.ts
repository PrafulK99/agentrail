// Core's journey linker: joins a tenant's steps on the correlation keys they
// carry (a trace and its spans, a session, a served marker seen again, an
// agent registration) and on nothing else. No model, score, address, client
// description or fingerprint enters a decision; every link is a proof.
export { DEFAULT_LINKAGE_CONFIG } from './config.js';
export {
  DuplicateEventError,
  DuplicateSpanError,
  MixedTenantError,
} from './errors.js';
export { joinKeysOf } from './keys.js';
export { linkJourneys, type LinkInput } from './link.js';
