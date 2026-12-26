import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { NamedError } from "@opencorvus-ai/util/error"
import { disposeHttpResponseBody, fetchHttpResponseOwner, readHttpResponseBody } from "@/util/http-response-body"
import { createHash } from "node:crypto"
import { Config } from "@/config/config"
import z from "zod"

export namespace PackageUpdateClient {
  export const NotConfiguredError = NamedError.create(
    "PackageUpdateServerNotConfiguredError",
    z.object({ message: z.string() }),
  )

  export const FetchError = NamedError.create(
    "PackageUpdateFetchError",
    z.object({ message: z.string() }),
  )

  export const Source = z.enum(["builtin", "server"])
  export type Source = z.infer<typeof Source>

  export const Kind = z.enum(["expert_squad", "skill"])
  export type Kind = z.infer<typeof Kind>

  const ArchiveEnvelope = z
    .object({
      kind: Kind,
      identity: z.string().min(1),
      version: z.string().trim().min(1),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      archive_base64: z.string().min(1),
    })
    .strict()

  export interface Archive {
    version: string
    bytes: Uint8Array
  }

  function archivePath(kind: Kind, identity: string) {
    const segment = kind === "expert_squad" ? "expert-squads" : "skills"
    return `v1/${segment}/${encodeURIComponent(identity)}`
  }

  function decodeCanonicalBase64(value: string): Uint8Array {
    const bytes = Uint8Array.from(Buffer.from(value, "base64"))
    if (Buffer.from(bytes).toString("base64") !== value) {
      throw new FetchError({ message: "Package update server returned non-canonical base64 archive data" })
    }
    return bytes
  }

  export async function fetchArchive(input: {
    kind: Kind
    identity: string
    fetcher?: typeof fetch
    signal?: AbortSignal
  }): Promise<Archive> {
    input.signal?.throwIfAborted()
    const identity = input.identity.trim()
    if (!identity) throw new FetchError({ message: "Package update identity is required" })
    const config = await Config.get()
    const serverURL = config.package_updates?.server_url?.trim()
    if (!serverURL) {
      throw new NotConfiguredError({
        message: "Package update server is not configured. Set package_updates.server_url in OpenCorvus configuration.",
      })
    }

    let baseURL: URL
    try {
      baseURL = new URL(serverURL)
    } catch {
      throw new FetchError({ message: `Invalid package_updates.server_url: ${serverURL}` })
    }
    if (!["http:", "https:"].includes(baseURL.protocol) || baseURL.search || baseURL.hash) {
      throw new FetchError({
        message: "package_updates.server_url must use http:// or https:// without query parameters or fragments",
      })
    }
    if (!baseURL.pathname.endsWith("/")) baseURL.pathname = `${baseURL.pathname}/`
    const url = new URL(archivePath(input.kind, identity), baseURL)
    const deadline = AbortSignal.timeout(10_000)
    const signal = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline
    signal.throwIfAborted()
    const owner = await fetchHttpResponseOwner(signal => (input.fetcher ?? fetch)(url, { signal }), signal)
    const { response } = owner
    if (!response.ok) {
      const error = new FetchError({
        message: `Package update server request failed: ${response.status} ${response.statusText}`,
      })
      await disposeHttpResponseBody(owner, error)
      throw error
    }
    // The base64 body plus bounded identity, version and JSON framing.
    const maxBytes = EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.base64Characters + 64 * 1024
    const oversized = () => new FetchError({ message: `Package update response exceeds ${maxBytes} bytes` })
    if (Number(response.headers.get("content-length")) > maxBytes) {
      const error = oversized()
      await disposeHttpResponseBody(owner, error)
      throw error
    }
    let envelope: z.infer<typeof ArchiveEnvelope>
    try {
      const bytesJSON = await readHttpResponseBody(owner, { maxBytes, error: oversized })
      signal.throwIfAborted()
      envelope = ArchiveEnvelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytesJSON)))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof FetchError || (error instanceof Error && error.name === "AbortError")) throw error
      throw new FetchError({ message: "Package update server returned an invalid archive response" }, { cause: error })
    }
    if (envelope.kind !== input.kind) {
      throw new FetchError({
        message: `Package update kind mismatch: expected ${input.kind}, received ${envelope.kind}`,
      })
    }
    if (envelope.identity !== identity) {
      throw new FetchError({
        message: `Package update identity mismatch: expected ${identity}, received ${envelope.identity}`,
      })
    }
    const bytes = decodeCanonicalBase64(envelope.archive_base64)
    const digest = createHash("sha256").update(bytes).digest("hex")
    if (digest !== envelope.sha256) {
      throw new FetchError({
        message: `Package update archive digest mismatch: expected ${envelope.sha256}, received ${digest}`,
      })
    }
    return { version: envelope.version, bytes }
  }
}
