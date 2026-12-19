import { createHash } from "node:crypto"
import { NamedError } from "@opencorvus-ai/util/error"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"

export namespace SkillMarket {
  export const ID = "skills-sh" as const
  export const ORIGIN = "https://skills.sh" as const
  const REQUEST_TIMEOUT_MS = 20_000
  const MAX_FILES = 200
  const MAX_FILE_BYTES = 2 * 1024 * 1024
  const MAX_BUNDLE_BYTES = 10 * 1024 * 1024
  const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024
  const MAX_DOWNLOAD_RESPONSE_BYTES = 20 * 1024 * 1024

  export const UpstreamError = NamedError.create(
    "SkillMarketUpstreamError",
    z
      .object({
        operation: z.enum(["search", "download"]),
        endpoint: z.string().url(),
        message: z.string(),
        status: z.number().int().optional(),
      })
      .strict(),
  )

  export const SourceUnavailableError = NamedError.create(
    "SkillMarketSourceUnavailableError",
    z.object({
      id: z.string(),
      source: z.string(),
      source_type: z.literal("well-known"),
      message: z.string(),
    }).strict(),
  )

  export const Provider = z
    .object({
      id: z.literal(ID),
      name: z.literal("skills.sh"),
      provider: z.literal("skills.sh"),
      description: z.string(),
      homepage: z.literal(ORIGIN),
      api_origin: z.literal(ORIGIN),
      searchable: z.literal(true),
      exact_install: z.literal(true),
      trust: z.literal("curated"),
      recommended_policy: z.literal("deny"),
    })
    .strict()

  export const SearchInput = z
    .object({
      query: z.string().trim().min(2).max(120),
      limit: numericInput(z.number().int().min(1).max(20).default(10)),
    })
    .strict()

  export const Identity = z
    .string()
    .trim()
    .regex(/^[a-z0-9_.-]+\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/i)
    .refine((value) => value.split("/").every(portableIdentitySegment), {
      message: "Skill Market identity segments must be portable directory names",
    })

  const WebsiteIdentity = z.string().trim()
    .regex(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i)
    .refine((value) => {
      const [host, slug] = value.split("/")
      return z.hostname().safeParse(host).success && slug !== "." && slug !== ".."
    }, { message: "Skill Market website identity must contain a hostname and a URL-safe skill slug" })

  export const CatalogIdentity = z.union([Identity, WebsiteIdentity])

  const CandidateBase = z
    .object({
      id: z.string(),
      skill_id: z.string(),
      name: z.string(),
      source: z.string(),
      installs: z.number().int().nonnegative(),
      homepage: z.string().url(),
    })
    .strict()

  export const Candidate = z.discriminatedUnion("source_type", [
    CandidateBase.extend({ source_type: z.literal("github"), repository: z.string().url() }),
    CandidateBase.extend({ source_type: z.literal("well-known") }),
  ])

  export const BundleFile = z
    .object({
      path: z.string(),
      content: z.string(),
    })
    .strict()

  export const Bundle = z
    .object({
      id: z.string(),
      source: z.string(),
      skill_id: z.string(),
      upstream_hash: z.string().optional(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      files: BundleFile.array(),
    })
    .strict()

  const SearchResponse = z.object({
    skills: z
      .object({
        id: z.string().min(1),
        skillId: z.string().min(1),
        name: z.string().min(1),
        installs: z.number().int().nonnegative(),
        source: z.string().min(1),
      })
      .array(),
  })

  const DownloadResponse = z.object({
    files: z
      .object({
        path: z.string().min(1),
        contents: z.string(),
      })
      .array()
      .max(MAX_FILES),
    hash: z.string().min(1).optional(),
  })

  export function provider() {
    return Provider.parse({
      id: ID,
      name: "skills.sh",
      provider: "skills.sh",
      description: "Searchable Agent Skills directory with exact, content-hashed Skill bundle downloads.",
      homepage: ORIGIN,
      api_origin: ORIGIN,
      searchable: true,
      exact_install: true,
      trust: "curated",
      recommended_policy: "deny",
    })
  }

  export function identity(raw: string) {
    const id = CatalogIdentity.parse(raw)
    const segments = id.split("/")
    if (segments.length === 2) {
      const [source, skillID] = segments as [string, string]
      return { source_type: "well-known" as const, id, source, skillID }
    }
    const [owner, repository, skillID] = segments.map((segment) => segment.toLowerCase()) as [string, string, string]
    return {
      source_type: "github" as const,
      id: `${owner}/${repository}/${skillID}`,
      source: `${owner}/${repository}`,
      owner,
      repository,
      skillID,
    }
  }

  export function repositoryIdentity(raw: string) {
    const parsed = identity(raw)
    if (parsed.source_type === "github") return parsed
    throw new SourceUnavailableError({
      id: parsed.id,
      source: parsed.source,
      source_type: parsed.source_type,
      message: "This Skill Market source supports catalog listings only.",
    })
  }

  export async function search(raw: z.input<typeof SearchInput>) {
    const input = SearchInput.parse(raw)
    const url = new URL("/api/search", ORIGIN)
    url.searchParams.set("q", input.query)
    url.searchParams.set("limit", String(input.limit))
    try {
      const response = SearchResponse.parse(await requestJson(url, "search"))
      return Candidate.array().parse(
        response.skills.map((item) => {
          const parsed = identity(item.id)
          const expectedSkillID = parsed.source_type === "github" ? item.skillId.toLowerCase() : item.skillId
          if (parsed.source.toLowerCase() !== item.source.toLowerCase() || parsed.skillID !== expectedSkillID) {
            throw new Error(`Skill Market search identity mismatch: ${parsed.id}`)
          }
          return {
            id: parsed.id,
            source_type: parsed.source_type,
            skill_id: parsed.skillID,
            name: item.name,
            source: parsed.source_type === "github" ? parsed.source : item.source,
            installs: item.installs,
            homepage: `${ORIGIN}/${parsed.id}`,
            ...(parsed.source_type === "github" ? { repository: `https://github.com/${parsed.source}` } : {}),
          }
        }),
      )
    } catch (error) {
      throw asUpstreamError("search", url, error)
    }
  }

  export async function download(rawID: string) {
    const parsed = repositoryIdentity(rawID)
    const url = new URL(
      `/api/download/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repository)}/${encodeURIComponent(parsed.skillID)}`,
      ORIGIN,
    )
    try {
      const response = DownloadResponse.parse(await requestJson(url, "download"))
      if (response.files.length === 0) throw new Error(`Skill Market bundle is empty: ${parsed.id}`)

      const seen = new Set<string>()
      let totalBytes = 0
      const files = response.files.map((file) => {
        const filePath = safeBundlePath(file.path)
        const key = filePath.normalize("NFC").toLowerCase()
        if (seen.has(key)) throw new Error(`Skill Market bundle contains a duplicate path: ${filePath}`)
        seen.add(key)
        const bytes = Buffer.byteLength(file.contents, "utf8")
        if (bytes > MAX_FILE_BYTES) throw new Error(`Skill Market bundle file is too large: ${filePath}`)
        totalBytes += bytes
        if (totalBytes > MAX_BUNDLE_BYTES) {
          throw new Error(`Skill Market bundle is larger than ${MAX_BUNDLE_BYTES} bytes`)
        }
        return { path: filePath, content: file.contents }
      })
      const skillFiles = files.filter((file) => file.path.toLowerCase() === "skill.md")
      if (skillFiles.length !== 1) {
        throw new Error(`Skill Market bundle must contain exactly one root SKILL.md: ${parsed.id}`)
      }

      return Bundle.parse({
        id: parsed.id,
        source: parsed.source,
        skill_id: parsed.skillID,
        upstream_hash: response.hash,
        hash: digest(files),
        files,
      })
    } catch (error) {
      throw asUpstreamError("download", url, error)
    }
  }

  export function invalidBundleError(rawID: string, cause: unknown) {
    const parsed = repositoryIdentity(rawID)
    const endpoint = new URL(
      `/api/download/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repository)}/${encodeURIComponent(parsed.skillID)}`,
      ORIGIN,
    )
    return new UpstreamError(
      {
        operation: "download",
        endpoint: publicEndpoint(endpoint),
        message: "Skill Market download returned an invalid Skill bundle.",
      },
      { cause },
    )
  }

  function portableIdentitySegment(segment: string) {
    return classifyEntryBasename(segment, true) === "valid"
  }

  function safeBundlePath(raw: string) {
    if (raw.includes("\\") || raw.startsWith("/") || /^[a-z]:/i.test(raw) || raw.includes("\0")) {
      throw new Error(`Skill Market bundle contains an unsafe path: ${raw}`)
    }
    const segments = raw.split("/")
    if (segments.some((segment) => classifyEntryBasename(segment, true) !== "valid")) {
      throw new Error(`Skill Market bundle contains an unsafe path: ${raw}`)
    }
    return segments.join("/")
  }

  function digest(files: readonly z.infer<typeof BundleFile>[]) {
    const hash = createHash("sha256")
    for (const file of [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))) {
      hash.update(file.path)
      hash.update("\0")
      hash.update(file.content)
      hash.update("\0")
    }
    return hash.digest("hex")
  }

  async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
    const rawLength = response.headers?.get("content-length")
    if (rawLength !== null && rawLength !== undefined) {
      const declaredLength = Number(rawLength)
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new RangeError(`Response exceeded ${maxBytes} bytes`)
      }
    }
    if (!response.body) {
      const text = await response.text()
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new RangeError(`Response exceeded ${maxBytes} bytes`)
      }
      return text
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new RangeError(`Response exceeded ${maxBytes} bytes`)
        }
        chunks.push(value)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks, totalBytes).toString("utf8")
  }

  async function requestJson(url: URL, operation: "search" | "download") {
    let response: Response
    try {
      response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "OpenCorvus Skill Market" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new UpstreamError(
        {
          operation,
          endpoint: publicEndpoint(url),
          message: `Skill Market ${operation} request failed.`,
        },
        { cause: error },
      )
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new UpstreamError({
        operation,
        endpoint: publicEndpoint(url),
        message: `Skill Market ${operation} request returned HTTP ${response.status}.`,
        status: response.status,
      })
    }
    const maxBytes = operation === "search" ? MAX_SEARCH_RESPONSE_BYTES : MAX_DOWNLOAD_RESPONSE_BYTES
    let text: string
    try {
      text = await readBoundedResponseText(response, maxBytes)
    } catch (error) {
      throw new UpstreamError(
        {
          operation,
          endpoint: publicEndpoint(url),
          message:
            error instanceof RangeError
              ? `Skill Market ${operation} response exceeded ${maxBytes} bytes.`
              : `Skill Market ${operation} returned invalid JSON.`,
        },
        { cause: error },
      )
    }
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new UpstreamError(
        {
          operation,
          endpoint: publicEndpoint(url),
          message: `Skill Market ${operation} returned invalid JSON.`,
        },
        { cause: error },
      )
    }
  }

  function publicEndpoint(url: URL) {
    return `${url.origin}${url.pathname}`
  }

  function asUpstreamError(operation: "search" | "download", url: URL, error: unknown) {
    if (UpstreamError.isInstance(error)) return error
    return new UpstreamError(
      {
        operation,
        endpoint: publicEndpoint(url),
        message: `Skill Market ${operation} returned an invalid response.`,
      },
      { cause: error },
    )
  }
}
