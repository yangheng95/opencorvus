import { ApiError } from "../services/api"
import { projectDirectoryKey } from "./project-directory"

export type WorkspaceDirectoryFailure =
  | { kind: "missing" | "not-directory"; directory: string }
  | { kind: "host-path" }

function readDirectWorkspaceDirectoryFailure(error: unknown): WorkspaceDirectoryFailure | undefined {
  if (!(error instanceof ApiError) || error.status !== 400) return
  const body = error.body
  if (!body || typeof body !== "object" || Array.isArray(body)) return
  const envelope = body as Record<string, unknown>
  const data = envelope.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return
  const detail = data as Record<string, unknown>
  if (
    envelope.name === "ProjectDirectoryIntegrityError" &&
    typeof detail.directory === "string" &&
    (detail.reason === "missing" || detail.reason === "not-directory")
  ) {
    return { kind: detail.reason, directory: detail.directory }
  }
  if (
    envelope.name === "InvalidDirectoryError" &&
    typeof detail.value === "string" &&
    (detail.reason === "windows-path-on-posix" || detail.reason === "posix-path-on-windows")
  ) {
    return { kind: "host-path" }
  }
}

export function readWorkspaceDirectoryFailure(error: unknown): WorkspaceDirectoryFailure | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current)
    const failure = readDirectWorkspaceDirectoryFailure(current)
    if (failure) return failure
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined
  }
}

export function isMissingProjectDirectoryError(error: unknown, directory: string): boolean {
  if (error instanceof AggregateError) {
    return error.errors.some((cause) => isMissingProjectDirectoryError(cause, directory))
  }
  const failure = readWorkspaceDirectoryFailure(error)
  return failure?.kind === "missing" && projectDirectoryKey(failure.directory) === projectDirectoryKey(directory)
}
