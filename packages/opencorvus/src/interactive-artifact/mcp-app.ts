import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { InteractiveArtifactTable } from "@/session/session.sql"
import { Database, and, eq } from "@/storage/db"
import { RESOURCE_MIME_TYPE, McpUiResourceMetaSchema } from "@modelcontextprotocol/ext-apps/app-bridge"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { MCP } from "@/mcp"
import {
  findInteractiveArtifact,
  insertInteractiveArtifactInTransaction,
  InteractiveArtifactConflictError,
  prepareInteractiveArtifactRecord,
} from "./persist"
import type { McpAppAuthority } from "./mcp-app-lifecycle"
import type { InteractiveArtifactRecord } from "./schema"

const MAX_RESOURCE_PAGES = 100

function assertOrigin(value: string, kind: "connect" | "resource" | "frame" | "base"): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`MCP App ${kind} CSP entry is not an absolute origin: ${value}`)
  }
  const protocols = kind === "connect" ? new Set(["https:", "wss:"]) : new Set(["https:"])
  const wildcard = url.hostname.includes("*")
  const validWildcard =
    wildcard &&
    url.hostname.startsWith("*.") &&
    !url.hostname.slice(2).includes("*") &&
    url.hostname.slice(2).includes(".")
  if (
    !protocols.has(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (wildcard && !validWildcard)
  ) {
    throw new Error(`MCP App ${kind} CSP entry must be a credential-free secure origin: ${value}`)
  }
}

function validateResourceMetadata(value: unknown) {
  const metadata = McpUiResourceMetaSchema.parse(value ?? {})
  for (const origin of metadata.csp?.connectDomains ?? []) assertOrigin(origin, "connect")
  for (const origin of metadata.csp?.resourceDomains ?? []) assertOrigin(origin, "resource")
  for (const origin of metadata.csp?.frameDomains ?? []) assertOrigin(origin, "frame")
  for (const origin of metadata.csp?.baseUriDomains ?? []) assertOrigin(origin, "base")
  if (metadata.domain) {
    let domain: URL
    try {
      domain = new URL(`https://${metadata.domain}`)
    } catch {
      throw new Error(`MCP App dedicated domain is invalid: ${metadata.domain}`)
    }
    if (
      domain.hostname !== metadata.domain ||
      domain.username ||
      domain.password ||
      domain.port ||
      domain.pathname !== "/" ||
      domain.search ||
      domain.hash
    ) {
      throw new Error(`MCP App dedicated domain must be one exact hostname: ${metadata.domain}`)
    }
    throw new Error(
      `MCP App dedicated domain ${metadata.domain} cannot be honored by the sandboxed OpenCorvus Blob origin`,
    )
  }
  return metadata
}

async function findListedResourceMetadata(client: Client, timeout: number, resourceURI: string): Promise<unknown> {
  let cursor: string | undefined
  const seen = new Set<string>()
  for (let pageIndex = 0; pageIndex < MAX_RESOURCE_PAGES; pageIndex++) {
    const page = await client.listResources(cursor ? { cursor } : undefined, { timeout })
    const resource = page.resources.find((candidate) => candidate.uri === resourceURI)
    if (resource) return (resource._meta as { ui?: unknown } | undefined)?.ui
    cursor = page.nextCursor
    if (!cursor) return undefined
    if (seen.has(cursor)) throw new Error(`MCP App resource listing repeated pagination cursor ${cursor}`)
    seen.add(cursor)
  }
  throw new Error(`MCP App resource listing exceeded ${MAX_RESOURCE_PAGES} pages`)
}

type McpAppCall = {
  sessionID: string
  messageID: string
  mcpToolCallID: string
  binding: MCP.AppToolBinding
  authority: McpAppAuthority
}

export function matchesMcpAppBinding(
  payload: Extract<InteractiveArtifactRecord["payload"], { renderer: "mcp-app@1" }>,
  binding: MCP.AppToolBinding,
) {
  return payload.server.id === binding.serverID && payload.server.configDigest === binding.configDigest &&
    payload.resource.uri === binding.resourceURI && payload.tool.name === binding.tool.name &&
    isDeepStrictEqual(payload.tool.definition, JSON.parse(JSON.stringify(binding.tool)))
}

function existingCall(db: Database.TxOrDb, input: McpAppCall) {
  const table = InteractiveArtifactTable
  const row = db.select({ id: table.id }).from(table).where(and(
    eq(table.message_id, input.messageID), eq(table.mcp_tool_call_id, input.mcpToolCallID),
  )).get()
  if (!row) return
  const record = findInteractiveArtifact({
    sessionID: input.sessionID, projectID: Instance.project.id, artifactID: row.id,
  })
  if (!record || record.payload.renderer !== "mcp-app@1" ||
    !matchesMcpAppBinding(record.payload, input.binding) ||
    !isDeepStrictEqual(record.payload.server.authority, input.authority)) {
    throw new InteractiveArtifactConflictError({
      artifactID: row.id, message: `Conflicting MCP App owner for call ${input.mcpToolCallID}`,
    })
  }
  return record
}

export function findMcpAppCall(input: McpAppCall) {
  return Database.use(db => existingCall(db, input))
}

export async function materializeMcpAppArtifact(input: McpAppCall): Promise<InteractiveArtifactRecord> {
  if (!input.mcpToolCallID.trim()) throw new Error("MCP App requires a tool call ID")
  const existing = findMcpAppCall(input)
  if (existing) return existing
  await Session.getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
  if (!input.binding.resourceURI.startsWith("ui://")) {
    throw new Error(`MCP App resource must use ui://: ${input.binding.resourceURI}`)
  }
  return MCP.withBoundAppClient(input.binding, async (client, timeout) => {
    const capabilities = client.getServerCapabilities()
    if (!capabilities?.resources) {
      throw new Error(`MCP App server ${input.binding.serverID} does not expose resources`)
    }
    const listedMetadata = await findListedResourceMetadata(client, timeout, input.binding.resourceURI)
    const result = await client.readResource({ uri: input.binding.resourceURI }, { timeout })
    if (result.contents.length !== 1) {
      throw new Error(`MCP App resource ${input.binding.resourceURI} must return exactly one content item`)
    }
    const content = result.contents[0] as {
      uri?: unknown
      mimeType?: unknown
      text?: unknown
      blob?: unknown
      _meta?: { ui?: unknown }
    }
    if (content.uri !== input.binding.resourceURI) {
      throw new Error(`MCP App resource content URI does not match ${input.binding.resourceURI}`)
    }
    if (content.mimeType !== RESOURCE_MIME_TYPE) {
      throw new Error(`MCP App resource ${input.binding.resourceURI} must use ${RESOURCE_MIME_TYPE}`)
    }
    if (typeof content.text !== "string" || content.text.length === 0 || content.blob !== undefined) {
      throw new Error(`MCP App resource ${input.binding.resourceURI} must contain one non-empty HTML text item`)
    }
    const listed = validateResourceMetadata(listedMetadata)
    const item = validateResourceMetadata(content._meta?.ui)
    const metadata = validateResourceMetadata({
      ...listed,
      ...item,
      csp: { ...(listed.csp ?? {}), ...(item.csp ?? {}) },
      permissions: { ...(listed.permissions ?? {}), ...(item.permissions ?? {}) },
    })
    const record = await prepareInteractiveArtifactRecord({
      id: Identifier.ascending("artifact"),
      sessionID: input.sessionID,
      messageID: input.messageID,
      mcpToolCallID: input.mcpToolCallID,
      payload: {
        schemaVersion: "1",
        renderer: "mcp-app@1",
        title: input.binding.tool.title ?? input.binding.tool.name,
        server: {
          id: input.binding.serverID,
          configDigest: input.binding.configDigest,
          authority: input.authority,
        },
        tool: {
          name: input.binding.tool.name,
          definition: input.binding.tool,
          lifecycle: { status: "input-streaming", partialInput: {} },
        },
        resource: {
          uri: input.binding.resourceURI,
          mimeType: RESOURCE_MIME_TYPE,
          html: content.text,
          sha: createHash("sha256").update(content.text).digest("hex"),
          metadata,
        },
      },
    })
    // Resource reads are asynchronous. A concurrent owner may have committed
    // this exact call while the server was supplying the snapshot.
    return Database.immediateTransaction(db => {
      const prior = existingCall(db, input)
      if (prior) return prior
      insertInteractiveArtifactInTransaction(db, record)
      Session.writePartInTransaction(db, {
        type: "interactive-artifact",
        artifactID: record.id,
        id: Identifier.ascending("part"),
        sessionID: record.sessionID,
        messageID: record.messageID,
      })
      return record
    })
  })
}
