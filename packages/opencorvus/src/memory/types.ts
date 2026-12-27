import z from "zod"
import type { MemoryKind, MemorySource } from "./memory.sql"

type MemoryScope = "project"

export const MemoryFileSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  scope: z.literal("project"),
  title: z.string(),
  source: z.string(),
  kind: z.string(),
  key: z.string().optional(),
  importance: z.number(),
  confidence: z.number(),
  timeCreated: z.number(),
  timeUpdated: z.number(),
})

export const MemorySearchResultSchema = z.object({
  chunkId: z.string(),
  fileId: z.string(),
  fileTitle: z.string(),
  content: z.string(),
  excerpt: z.string().optional().describe("Original text around the match."),
  textCoverage: z.enum(["full_file", "excerpt"]).optional().describe("Whether content represents the full file or a bounded excerpt."),
  scope: z.literal("project"),
  source: z.string(),
  kind: z.string(),
  key: z.string().optional(),
  importance: z.number(),
  confidence: z.number(),
  score: z.number(),
  timeCreated: z.number(),
})

/**
 * Kinds the Host owns: per-project singleton documents addressed by
 * deterministic identity whose chunk content is a JSON envelope, not prose.
 * They are excluded from agent-facing reads, relevance search, and the full-text index.
 */
const HOST_OWNED_MEMORY_KINDS = ["user_message", "project_context"] as const

export type HostOwnedMemoryKind = (typeof HOST_OWNED_MEMORY_KINDS)[number]

export function isHostOwnedMemoryKind(kind: MemoryKind): kind is HostOwnedMemoryKind {
  return (HOST_OWNED_MEMORY_KINDS as readonly string[]).includes(kind)
}

export interface MemoryFile {
  /**
   * `importance` and `confidence` below are 0-100 integers self-reported by the
   * model that wrote the memory, and they are multiplied into the retrieval
   * score. They share a name with, but no scale or provenance with, the 0-1
   * values in intent analysis and DOM matching or the three-value labels in
   * fact-check and research.
   */
  id: string
  projectId: string
  scope: MemoryScope
  title: string
  source: MemorySource
  kind: MemoryKind
  key?: string
  importance: number
  confidence: number
  timeCreated: number
  timeUpdated: number
}

export interface MemoryChunk {
  id: string
  fileId: string
  projectId: string
  content: string
  tokenCount: number
  timeCreated: number
  timeUpdated: number
}

export interface MemorySearchResult {
  chunkId: string
  fileId: string
  fileTitle: string
  content: string
  excerpt?: string
  onlyChunk?: boolean
  scope: MemoryScope
  source: MemorySource
  kind: MemoryKind
  key?: string
  importance: number
  confidence: number
  score: number
  timeCreated: number
}

export type { MemoryKind, MemorySource }
