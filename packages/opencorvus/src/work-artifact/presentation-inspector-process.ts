import { inspectOfficePackageUnsafe } from "./office-runtime-base"
import { WorkbookReadback } from "./office-package-inspection"

if (process.env.OPENCORVUS_INTERNAL_WORK_ARTIFACT_INSPECTOR !== "1") {
  throw new Error("Work Artifact inspector process requires internal authority")
}

const chunks: Buffer[] = []
const format = process.env.OPENCORVUS_INTERNAL_WORK_ARTIFACT_FORMAT
if (format !== "pptx" && format !== "docx" && format !== "xlsx") throw new Error("Unsupported Office package format")
let bytes = 0
for await (const chunk of process.stdin) {
  const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
  bytes += value.byteLength
  if (bytes > 80 * 1024 * 1024) throw new Error("PPTX inspector input exceeds 83886080 bytes")
  chunks.push(value)
}
try {
  process.stdout.write(
    `${JSON.stringify({ ok: true, value: await inspectOfficePackageUnsafe(
      Buffer.concat(chunks, bytes), format,
      WorkbookReadback.optional().parse(process.env.OPENCORVUS_INTERNAL_WORK_ARTIFACT_WORKBOOK || undefined),
    ) })}\n`,
  )
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`,
  )
}
