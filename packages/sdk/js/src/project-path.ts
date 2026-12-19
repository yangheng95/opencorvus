import path from "node:path"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { z } from "zod"

export const PROJECT_RELATIVE_PATH_CONTRACT =
  "must be an exact canonical cross-platform forward-slash project-relative path"

export function isCanonicalProjectRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith(" ") ||
    value !== value.normalize("NFC") ||
    value.includes("\\")
  ) {
    return false
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || Boolean(path.win32.parse(value).root)) {
    return false
  }
  const segments = value.split("/")
  if (segments.some((segment) => classifyEntryBasename(segment, true) !== "valid" || segment.includes("\u007f"))) {
    return false
  }
  return path.posix.normalize(value) === value
}

export const ProjectRelativePathSchema = z
  .string()
  .min(1)
  .refine(isCanonicalProjectRelativePath, PROJECT_RELATIVE_PATH_CONTRACT)
