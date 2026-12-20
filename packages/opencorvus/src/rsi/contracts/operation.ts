import z from "zod"

export const RsiOperationSchema = z
  .strictObject({
    operationID: z.string(),
    correlationID: z.string(),
    scopeKey: z.string(),
    state: z.enum([
      "queued",
      "running",
      "cancelling",
      "reconciling",
      "activated",
      "staged",
      "promoted",
      "superseded",
      "rejected",
      "cancelled",
      "failed",
      "conflict",
      "noop",
      "done",
    ]),
    phase: z.string(),
    reasonCode: z.string(),
    candidateCommit: z.string().nullable(),
    activationID: z.string().nullable(),
    auditID: z.string().nullable(),
    eventSeq: z.number().nullable(),
    costMicro: z.number(),
    pendingMicro: z.number(),
    evidence: z.record(z.string(), z.unknown()).nullable(),
    evaluation: z.record(z.string(), z.unknown()).nullable(),
  })
  .meta({ ref: "RsiOperation" })
export type RsiOperation = z.infer<typeof RsiOperationSchema>
