/// <reference lib="es2024.string" />
import { classifyEntryBasename } from "./entry-basename.js"

export const PROJECT_RELATIVE_PATH_CONTRACT =
  "must be an exact canonical cross-platform forward-slash project-relative path"

/**
 * Pure, host-independent predicate for canonical cross-platform project-relative
 * POSIX paths shared by `@opencorvus-ai/sdk`, `@opencorvus-ai/plugin`, and
 * `@opencorvus-ai/transport-protocol`.
 */
export function isCanonicalProjectRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith(" ") ||
    !value.isWellFormed() ||
    value !== value.normalize("NFC") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    /^[A-Za-z]:/.test(value)
  ) {
    return false
  }
  const segments = value.split("/")
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes("\u007f") &&
      classifyEntryBasename(segment, true) === "valid",
  )
}
