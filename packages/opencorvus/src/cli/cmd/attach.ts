import { joinServerBaseUrl } from "@opencorvus-ai/transport-protocol"
import { serverAddress, type AttachOptions } from "./attach-options"
import path from "path"
import z from "zod"
import { createOpenCorvusClient, type OpenCorvusClient } from "@opencorvus-ai/sdk"
import { NamedError } from "@opencorvus-ai/util/error"
import { DEFAULT_SERVER_URL } from "../../server/defaults"
import { runRequest } from "./run-client"
import { runErrorObject } from "../run-error"
import { serverClientOptions } from "./server-client"

export { type AttachOptions, withAttachOptions } from "./attach-options"

/**
 * A failure reaching or being answered by a running server. Typed so the CLI
 * renders the operation and the server's own detail, instead of the generic
 * "check the log file" fallback an Agent Skills host would relay verbatim.
 */
export const AttachError = NamedError.create(
  "CliAttachError",
  z.object({
    operation: z.string(),
    baseUrl: z.string(),
    requestID: z.string().optional(),
    status: z.number().int().optional(),
    detail: z.string().optional(),
  }),
)

export function attachBaseUrl(explicit?: string): string {
  if (explicit !== undefined) return serverAddress(explicit)
  const configured = process.env.OPENCORVUS_URL?.trim()
  return serverAddress(configured || DEFAULT_SERVER_URL)
}

export function attachDirectory(explicit?: string): string {
  const candidate = explicit?.trim()
  if (!candidate) return process.cwd()
  if (path.posix.isAbsolute(candidate) || path.win32.isAbsolute(candidate)) return candidate
  return path.resolve(candidate)
}

export function printAttachedResult(format: string, result: unknown, ...lines: string[]): void {
  if (format === "json") console.log(JSON.stringify(result, null, 2))
  else for (const line of lines) console.log(line)
}

export type AttachSession = {
  client: OpenCorvusClient
  baseUrl: string
  directory: string
  /**
   * Unwrap an SDK response, converting a transport or HTTP failure into a
   * typed error that names the operation and the server it was sent to. An
   * Agent Skills host relays whatever we print, so the failing surface has to
   * be legible without reading the server log.
   */
  result<T>(operation: string, call: Promise<SdkResult<T>>): Promise<T>
}

type SdkResult<T> = { data?: T; error?: unknown; response?: Response }

/**
 * Bind to a running server. Basic credentials are read from the process
 * environment only — never from a command-line argument, so a password cannot
 * leak into shell history or a process listing.
 */
export function attach(args: Partial<AttachOptions>): AttachSession {
  const baseUrl = attachBaseUrl(args.url)
  const directory = attachDirectory(args.dir)
  const client = createOpenCorvusClient({ ...serverClientOptions(joinServerBaseUrl(baseUrl, "").href), directory })
  return {
    client,
    baseUrl,
    directory,
    async result<T>(operation: string, call: Promise<SdkResult<T>>): Promise<T> {
      try {
        return await runRequest(operation, call)
      } catch (cause) {
        const { data } = runErrorObject(cause)
        throw new AttachError({
          operation,
          baseUrl,
          status: typeof data.statusCode === "number" ? data.statusCode : undefined,
          requestID: typeof data.requestID === "string" ? data.requestID : undefined,
          detail: typeof data.message === "string" ? data.message : undefined,
        })
      }
    },
  }
}
