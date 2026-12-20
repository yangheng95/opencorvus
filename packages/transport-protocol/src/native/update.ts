import { z } from "zod"
import { ManagedServerOutcomeSchema } from "./server"

const DesktopUpdateCommandErrorSchema = z.strictObject({
  code: z.string().trim().min(1),
  message: z.string().trim().min(1),
  recovery: ManagedServerOutcomeSchema.optional(),
})

export type DesktopUpdateCommandError = z.infer<typeof DesktopUpdateCommandErrorSchema>

export function decodeDesktopUpdateCommandError(error: unknown): DesktopUpdateCommandError | undefined {
  const result = DesktopUpdateCommandErrorSchema.safeParse(error)
  return result.success ? result.data : undefined
}

export interface DesktopUpdateInfo {
  currentVersion: string
  available: boolean
  version?: string
  notes?: string
  publicationDate?: string
  downloadedBytes?: number
}

export interface DesktopUpdateProgress {
  version: string
  downloadedBytes: number
  totalBytes?: number
  finished: boolean
}

function requiredBytes(value: unknown, label: string): number {
  const bytes = optionalUpdateBytes(value, label)
  if (bytes === undefined) throw new DesktopUpdatePayloadError(label)
  return bytes
}

export function parseDesktopUpdateProgress(value: unknown): DesktopUpdateProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("progress")
  }
  const input = value as Record<string, unknown>
  if (typeof input.finished !== "boolean") throw new DesktopUpdatePayloadError("finished")
  return {
    version: requiredUpdateText(input.version, "version"),
    downloadedBytes: requiredBytes(input.downloadedBytes, "downloadedBytes"),
    totalBytes: optionalUpdateBytes(input.totalBytes, "totalBytes"),
    finished: input.finished,
  }
}

export class DesktopUpdatePayloadError extends Error {}

function requiredUpdateText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new DesktopUpdatePayloadError(label)
  return value.trim()
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return requiredUpdateText(value, label)
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new DesktopUpdatePayloadError(label)
  return value.trim() || undefined
}

function optionalUpdateBytes(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new DesktopUpdatePayloadError(label)
  }
  return value
}

export function parseDesktopUpdateInfo(value: unknown): DesktopUpdateInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("response")
  }
  const input = value as Record<string, unknown>
  const available = input.available
  if (typeof available !== "boolean") throw new DesktopUpdatePayloadError("available")
  const parsed: DesktopUpdateInfo = {
    currentVersion: requiredUpdateText(input.currentVersion, "currentVersion"),
    available,
    version: optionalString(input.version, "version"),
    notes: optionalText(input.notes, "notes"),
    publicationDate: optionalString(input.publicationDate, "publicationDate"),
    downloadedBytes: optionalUpdateBytes(input.downloadedBytes, "downloadedBytes"),
  }
  if (available && !parsed.version) throw new DesktopUpdatePayloadError("version")
  return parsed
}
