import type {
  Fingerprint as CollectorFingerprint,
  Frame as CollectorFrame,
  FrameBatch as CollectorFrameBatch,
  IngestEventInput,
} from '@agentrail/capture-schema';
import type {
  BrowserCall,
  Fingerprint,
  Frame,
  FrameBatch,
} from 'agentrail-browser';

/**
 * `GET /agentrail.js` serves the published `agentrail-browser` the API pins,
 * which keeps the collector's shapes as its own without importing the engine.
 * Each must be the other: a frame, batch, fingerprint or event the pinned
 * script sends that `POST /ingest/browser` would refuse, or one the collector
 * requires that the script never sends, fails to compile here (a field the
 * collector fills when absent is optional on both sides). A collector change
 * or a new pin that splits them is caught before every page running the tag
 * goes quiet.
 *
 * Checked by `typecheck` alone, so `vitest.config.ts` leaves this file out.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type Sent = BrowserCall['events'][number];
type SentRun = NonNullable<Sent['webmcp']>;
type SentCli = NonNullable<Sent['cli']>;
type FilledWhenAbsent = 'argumentBytes' | 'resultBytes';
/**
 * agentrail-browser types a WebMCP run's byte counts as always sent, though
 * the collector fills either when absent, as it does the HTTP byte counts the
 * script leaves out. Read here by that rule until the SDK types them optional
 * too.
 *
 * Since 0.4.0 it types a CLI's `evidence` as a readonly array, which the
 * collector parses as any array; only its mutability differs, so it is read
 * here as the collector's.
 */
type SentEvent = Omit<Sent, 'webmcp' | 'cli'> & {
  readonly webmcp?:
    | (Omit<SentRun, FilledWhenAbsent> & {
        readonly [K in FilledWhenAbsent]?: SentRun[K] | undefined;
      })
    | null
    | undefined;
  readonly cli?:
    | (Omit<SentCli, 'evidence'> & {
        readonly evidence: SentCli['evidence'][number][];
      })
    | null
    | undefined;
};

/** Exported only so the unused-variable rule leaves it alone: the check is the `satisfies`. */
export const AGENTRAIL_BROWSER_PARITY = {
  frame: true,
  frameBatch: true,
  fingerprint: true,
  event: true,
} satisfies {
  frame: Same<Frame, CollectorFrame>;
  frameBatch: Same<FrameBatch, CollectorFrameBatch>;
  fingerprint: Same<Fingerprint, CollectorFingerprint>;
  event: Same<SentEvent, IngestEventInput>;
};
