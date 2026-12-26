import { Session } from "@/session"
import { NamedError } from "@opencorvus-ai/util/error"
import type { Message } from "@/session/message"
import { authoritativeToolOutput, type CompletedToolPart } from "@/session/tool-output-authority"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { WORK_ARTIFACT_VALIDATE_TOOL_ID } from "./profile-registry"
import z from "zod"
import { prepareWorkArtifactPresentationDeliverable, WorkArtifactValidationReceiptPayload } from "./presentation"
import { type OfficeRuntimeDependencies, WORK_ARTIFACT_VALIDATION_RECEIPT_MIME } from "./office-runtime-base"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { OfficeValidationReceiptPayload, prepareOfficeDeliverable } from "./office-document"
import { OfficeSourceInput, officeDisplaySource } from "./office-source"

const ReceiptPayload = z.union([WorkArtifactValidationReceiptPayload, OfficeValidationReceiptPayload])

export const WorkArtifactReceiptSourceError = NamedError.create(
  "WorkArtifactReceiptSourceError",
  z.object({ message: z.string(), receiptUrl: z.string(), receiptSha: z.string() }),
)

const AuthorityOutput = z.object({
  validation_receipt: z.object({
    url: z.string().min(1),
    sha: z.string().regex(/^[a-f0-9]{64}$/),
    mime: z.literal(WORK_ARTIFACT_VALIDATION_RECEIPT_MIME),
  }),
  validation_receipt_payload: ReceiptPayload,
})

/**
 * Decide the authority from Session facts alone.
 *
 * This used to query `session.sql` directly and compare JSON keys of the part
 * `data` column as SQL strings, with the Tool id spelled as a literal inside
 * that SQL. Any layout change on the Session side would have made every
 * delivery fail with an error naming the receipt rather than the schema, and
 * the acceptance script had to hand-write a matching row to get past it.
 * Reading the same facts through the Session's own API is the pattern
 * `build/merge-back-publication-authority.ts` already uses.
 */
async function requireWorkArtifactValidationAuthorityFromFacts(input: {
  messages: readonly Message.WithParts[]
  receiptUrl: string
  receiptSha: string
}) {
  let evidenceFailure: unknown
  let malformed: unknown
  for (const message of input.messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.tool !== WORK_ARTIFACT_VALIDATE_TOOL_ID) continue
      if (part.state.status !== "completed") continue
      let decoded: unknown
      try {
        const resolved = await authoritativeToolOutput(part as CompletedToolPart)
        const raw =
          resolved.source === "message-part-output"
            ? rawToolResultOutput(resolved.output, part.state.metadata)
            : resolved.output
        decoded = JSON.parse(raw)
      } catch (error) {
        if (error instanceof SyntaxError) malformed ??= error
        else evidenceFailure ??= error
        continue
      }
      const authority = AuthorityOutput.safeParse(decoded)
      if (!authority.success) {
        if (decoded && typeof decoded === "object" && "validation_receipt" in decoded) malformed ??= authority.error
        continue
      }
      if (
        authority.data.validation_receipt.url === input.receiptUrl &&
        authority.data.validation_receipt.sha === input.receiptSha
      ) {
        const payload = authority.data.validation_receipt_payload
        const parsed = OfficeSourceInput.safeParse(part.state.input)
        if (!parsed.success) {
          malformed ??= parsed.error
          continue
        }
        const source = parsed.data
        if (source.source_url !== payload.source_url || source.profile !== payload.profile) continue
        return { payload, sourceFilename: source.source_filename }
      }
    }
  }
  if (evidenceFailure) throw evidenceFailure
  if (malformed) throw new WorkArtifactReceiptSourceError({
    receiptUrl: input.receiptUrl, receiptSha: input.receiptSha,
    message: "Malformed authoritative validation receipt output.",
  }, { cause: malformed })
  throw new WorkArtifactReceiptSourceError({
    receiptUrl: input.receiptUrl,
    receiptSha: input.receiptSha,
    message: `validation receipt has no completed host-owned ${WORK_ARTIFACT_VALIDATE_TOOL_ID} authority in this Session. ` +
      `received: url ${JSON.stringify(input.receiptUrl)} sha ${JSON.stringify(input.receiptSha)}, ` +
      `expected: a receipt published by a completed ${WORK_ARTIFACT_VALIDATE_TOOL_ID} call in the same Session.`,
  })
}

export async function requireWorkArtifactValidationAuthority(input: {
  sessionID: string
  receiptUrl: string
  receiptSha: string
}) {
  return await requireWorkArtifactValidationAuthorityFromFacts({
    messages: await Session.messages({ sessionID: input.sessionID }),
    receiptUrl: input.receiptUrl,
    receiptSha: input.receiptSha,
  })
}

export async function prepareAuthorizedWorkArtifactPresentationDeliverable(input: {
  raw: unknown
  sessionID: string
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
  deadline?: number
}) {
  const raw = z
    .object({
      validation_receipt_url: z.string().min(1),
      validation_receipt_sha: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .passthrough()
    .parse(input.raw)
  const authority = await requireWorkArtifactValidationAuthority({
    sessionID: input.sessionID,
    receiptUrl: raw.validation_receipt_url,
    receiptSha: raw.validation_receipt_sha,
  })
  const checked = await prepareWorkArtifactPresentationDeliverable(input)
  if (JSON.stringify(authority.payload) !== JSON.stringify(checked.priorReceiptPayload)) {
    throw new Error("validation receipt authority payload does not match the canonical receipt")
  }
  return { ...checked, source: officeDisplaySource(checked.source, authority.sourceFilename) }
}

export async function prepareAuthorizedOfficeDeliverable(
  input: Parameters<typeof prepareOfficeDeliverable>[0] & { sessionID: string },
) {
  const raw = z
    .object({ validation_receipt_url: z.string().min(1), validation_receipt_sha: z.string().regex(/^[a-f0-9]{64}$/) })
    .passthrough()
    .parse(input.raw)
  const authority = await requireWorkArtifactValidationAuthority({
    sessionID: input.sessionID,
    receiptUrl: raw.validation_receipt_url,
    receiptSha: raw.validation_receipt_sha,
  })
  const checked = await prepareOfficeDeliverable({ ...input, sourceFilename: authority.sourceFilename })
  if (JSON.stringify(authority.payload) !== JSON.stringify(checked.priorReceiptPayload))
    throw new Error("validation receipt authority payload does not match the canonical receipt")
  return checked
}
