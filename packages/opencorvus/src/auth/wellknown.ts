// Organization well-known auth manifest inspection (/.well-known/opencorvus).
// Synchronized from anomalyco/opencode packages/core/src/wellknown.ts.

import z from "zod"

export const WellKnownAuthManifest = z.object({
  command: z.array(z.string().min(1)).min(1),
  env: z.string().min(1),
})

export const WellKnownRemoteConfig = z.object({
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
})

export const WellKnownManifest = z.object({
  auth: WellKnownAuthManifest.optional(),
  config: z.record(z.string(), z.unknown()).nullable().optional(),
  remote_config: WellKnownRemoteConfig.optional(),
})

export type WellKnownManifest = z.infer<typeof WellKnownManifest>

export function normalizeWellKnownOrigin(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "")
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Well-known auth URL must use http:// or https://: ${input}`)
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
}

export async function fetchWellKnownManifest(
  origin: string,
  signal?: AbortSignal,
): Promise<{ origin: string; url: string; manifest: WellKnownManifest }> {
  const normalized = normalizeWellKnownOrigin(origin)
  const url = `${normalized}/.well-known/opencorvus`
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: signal ?? AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`Failed to fetch well-known manifest from ${url}: HTTP ${response.status}`)
  }
  const json = (await response.json()) as unknown
  const parsed = WellKnownManifest.safeParse(json)
  if (!parsed.success) {
    throw new Error(`Invalid well-known manifest returned by ${url}`)
  }
  return { origin: normalized, url, manifest: parsed.data }
}
