import { Filesystem } from "@/util/filesystem"
import { LOCAL_DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"

/** Preserve the real Multipurpose Internet Mail Extensions (MIME) type for a file passed to `opencorvus run`. */
export async function runFileMime(resolvedPath: string): Promise<string> {
  if (await Filesystem.isDir(resolvedPath)) return LOCAL_DIRECTORY_REFERENCE_MIME
  return Filesystem.mimeType(resolvedPath)
}
