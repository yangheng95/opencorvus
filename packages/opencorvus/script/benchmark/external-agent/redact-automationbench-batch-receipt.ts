import { batchArtifactName, decodeBatchArtifact, decodeBatchReceipt, publishAtomic } from "./batch-artifact"
import z from "zod"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { CredentialRedactor } from "../../real-provider-audit"
const redactor = new CredentialRedactor()

const receiptValue = process.argv[2]
if (!receiptValue || process.argv.length !== 3) {
  throw new Error("Usage: bun redact-automationbench-batch-receipt.ts <batch-receipt.json>")
}
const receiptPath = path.resolve(receiptValue)
const root = path.dirname(path.dirname(receiptPath))
const manifests = (await fs.readdir(root)).filter((name) => /^automationbench-case-set-\d+\.json$/.test(name))
if (manifests.length !== 1) throw new Error("Expected one frozen case set")
const manifest = z
  .object({ selection: z.object({ count: z.number().int() }), cases: z.array(z.unknown()) })
  .parse(JSON.parse(await fs.readFile(path.join(root, manifests[0]), "utf8")))
if (manifest.cases.length !== manifest.selection.count) throw new Error("Invalid frozen case count")
const fileMatch = decodeBatchArtifact(path.basename(receiptPath), manifest.selection.count)
if (fileMatch?.kind !== "receipt") throw new Error("Redaction requires a batch receipt")
const redactionReceiptPath = path.join(
  path.dirname(receiptPath),
  batchArtifactName(fileMatch.index, fileMatch.runID, "redaction-receipt", manifest.selection.count),
)
await fs.stat(redactionReceiptPath).then(
  () => {
    throw new Error("Batch receipt already has a redaction chain")
  },
  (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  },
)
const before = await fs.readFile(receiptPath)
const receipt = decodeBatchReceipt(before.toString("utf8"))
if (receipt.batch_run_id !== fileMatch.runID || receipt.batch_index !== fileMatch.index) {
  throw new Error("Batch receipt filename and durable batch identity do not match")
}
let changed = 0
for (const waveName of ["wave_1", "wave_2"] as const) {
  const launched = receipt[waveName]?.launched
  if (!Array.isArray(launched)) continue
  for (const item of launched) {
    if (typeof item?.stderr_tail !== "string") continue
    const safe = redactor.diagnostic(item.stderr_tail)
    if (safe !== item.stderr_tail) changed++
    item.stderr_tail = safe
  }
}
if (changed === 0) throw new Error("Batch receipt contained no labelled Provider diagnostic secret")
const after = Buffer.from(JSON.stringify(receipt, null, 2) + "\n")
const sha256 = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex")
const redactionReceipt = {
  schema_version: 1,
  kind: "automationbench_batch_receipt_secret_redaction",
  target: path.basename(receiptPath),
  created_at: Date.now(),
  reason: "provider_response_header_diagnostic_disclosure",
  redacted_labels: ["set-cookie", "x-codex-turn-state"],
  changed_stderr_tails: changed,
  before_sha256: sha256(before),
  after_sha256: sha256(after),
}
await publishAtomic(receiptPath, after)
await publishAtomic(redactionReceiptPath, JSON.stringify(redactionReceipt, null, 2) + "\n")
process.stdout.write(JSON.stringify({ receipt: receiptPath, redaction_receipt: redactionReceiptPath, changed }) + "\n")
