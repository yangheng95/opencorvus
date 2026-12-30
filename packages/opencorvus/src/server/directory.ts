import { HTTPException } from "hono/http-exception"
import { Filesystem } from "@/util/filesystem"

export function selectProjectDirectory(input: {
  queryDirectory?: string
  queryDirectories?: readonly string[]
  headerDirectory?: string
}): string | undefined {
  if (input.queryDirectories && input.queryDirectories.length > 1) {
    throw new HTTPException(400, {
      message: "Repeated directory query parameter is not allowed",
    })
  }
  const queryDirectory = input.queryDirectories?.[0] ?? input.queryDirectory
  if (queryDirectory?.trim()) return queryDirectory
  if (input.headerDirectory?.trim()) return input.headerDirectory
  return undefined
}

export function resolveRequestProjectDirectory(rawDirectory: string): string {
  return Filesystem.resolveAbsolute(rawDirectory.trim())
}
