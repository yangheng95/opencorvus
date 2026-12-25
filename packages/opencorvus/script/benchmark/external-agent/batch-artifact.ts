import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"

type Kind = "plan" | "receipt" | "redaction-receipt"
export function batchArtifactName(index: number, runID: string, kind: Kind, caseCount: number) {
  if (
    !Number.isSafeInteger(caseCount) ||
    caseCount % 5 ||
    !Number.isSafeInteger(index) ||
    index < 1 ||
    index > caseCount / 5 ||
    !z.uuid().safeParse(runID).success
  )
    throw new Error("Invalid batch artifact identity")
  return "batch-" + String(index).padStart(2, "0") + "-" + runID + "-" + kind + ".json"
}

export function decodeBatchArtifact(name: string, caseCount: number) {
  const match = /^batch-(\d{2,})-([a-f0-9-]{36})-(plan|redaction-receipt|receipt)\.json$/.exec(name)
  if (!match) return
  const index = Number(match[1]),
    runID = match[2],
    kind = match[3] as Kind
  try {
    if (name === batchArtifactName(index, runID, kind, caseCount)) return { index, runID, kind }
  } catch {
    return
  }
}

export async function publishAtomic(file: string, data: string | Uint8Array) {
  const temp = path.join(path.dirname(file), "." + path.basename(file) + "." + crypto.randomUUID() + ".tmp")
  const handle = await fs.open(temp, "wx", 0o600)
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true })
  }
}

const slotIdentity = z.looseObject({
  case_index: z.number().int().positive(),
  profile: z.enum(["base", "advanced"]),
  run_id: z.string().min(1),
})
const wave = z.looseObject({
  launched: z.array(
    slotIdentity.extend({
      run_id: slotIdentity.shape.run_id.nullable(),
      run_status: z.string().nullable(),
      exit_code: z.number().int(),
      stderr_tail: z.string().optional(),
    }),
  ),
  eligible: z.array(slotIdentity),
})
export const BatchReceiptSchema = z.looseObject({
  schema_version: z.literal(1),
  batch_run_id: z.uuid(),
  batch_index: z.number().int().positive(),
  status: z.enum(["failed", "completed"]),
  repetition: z.number().int().positive().optional(),
  wave_1: wave.optional(),
  wave_2: wave.optional(),
})
export function decodeBatchReceipt(raw: string) {
  try {
    return BatchReceiptSchema.parse(JSON.parse(raw))
  } catch {
    throw new Error("Invalid AutomationBench batch receipt")
  }
}

export async function readBatchReceipt(planPath: string, identity: { index: number; runID: string }, count: number) {
  const target = path.join(path.dirname(planPath), batchArtifactName(identity.index, identity.runID, "receipt", count))
  const raw = await fs.readFile(target, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  if (raw === undefined) return
  const receipt = decodeBatchReceipt(raw)
  if (receipt.batch_run_id !== identity.runID || receipt.batch_index !== identity.index)
    throw new Error("Batch receipt and plan identities disagree")
  return receipt
}
