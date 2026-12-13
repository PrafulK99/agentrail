import type {
  AgentReadinessCheck,
  CaptureBundle,
  Finding,
  ReadinessLookups,
} from '@agentrail/readiness-contracts';

/** An earlier check family: how it judges one scan's evidence. */
export interface CheckDefinition extends AgentReadinessCheck {
  /** What the readiness page calls the family; read by id, never stored. */
  name: string;
  /** Its repeated captures of one resource merge into one finding. */
  mergesRepeats: boolean;
  /** `lookups` is what outside sources said; only a family that reads them takes it. */
  evaluate(
    bundle: CaptureBundle,
    lookups: ReadinessLookups,
  ): readonly Finding[];
}
