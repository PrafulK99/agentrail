export interface WorkerBatch {
  countActive(): Promise<number>;
  submit(): Promise<void>;
}

export type WorkerBatchFactory = (input: {
  readonly region: string;
  readonly jobQueue: string;
  readonly jobDefinition: string;
}) => WorkerBatch;

export interface WorkerPool {
  readonly batch: WorkerBatch;
  readonly capacity: number;
}
