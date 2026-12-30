#!/usr/bin/env bun
import { fileURLToPath } from "url"

const dir = fileURLToPath(new URL("..", import.meta.url))

import { $ } from "bun"
import fs from "node:fs/promises"
import { readFileSync } from "node:fs"
import path from "path"
import ts from "typescript"
import { replaceGeneratedArtifactsAfterSuccessfulBuild } from "./generation-transaction.js"

const sdkRoot = path.resolve(dir, "..")
const repositoryRoot = path.resolve(sdkRoot, "../..")
const routePolicySource = "packages/transport-protocol/src/route-policy.ts"
const routePolicySourcePath = path.resolve(repositoryRoot, routePolicySource)
const platformArtifactToolIDsSource = "packages/util/src/platform-artifact-tool-ids.ts"

import { createClient } from "@hey-api/openapi-ts"

const defaultsPath = path.resolve(dir, "..", "..", "opencorvus", "server-defaults.json")

async function rmWithinPackage(target: string, options: { recursive?: boolean } = {}) {
  const root = path.resolve(dir)
  const resolved = path.resolve(dir, target)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`refusing to delete path outside SDK package: ${resolved}`)
  }

  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await fs.rm(resolved, { force: true, recursive: options.recursive ?? false })
      return
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes(code) || attempt === 20) throw error
      Bun.gc(true)
      await Bun.sleep(100 * attempt)
    }
  }
}

async function writeFileWithRetry(file: string, contents: string) {
  const directory = path.dirname(file)
  await fs.mkdir(directory, { recursive: true })

  for (let attempt = 1; attempt <= 60; attempt++) {
    const tempFile = path.join(directory, `.${path.basename(file)}.${process.pid}.${attempt}.tmp`)
    try {
      await fs.writeFile(tempFile, contents)
      await fs.rename(tempFile, file)
      return
    } catch (error) {
      await fs.rm(tempFile, { force: true }).catch(() => undefined)
      const code =
        error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
      if (!["EBUSY", "EUNKNOWN", "EPERM"].includes(code) || attempt === 60) throw error
      Bun.gc(true)
      await Bun.sleep(Math.min(250 * attempt, 2_000))
    }
  }
}

async function waitForGeneratedClient(root: string) {
  const checks = [
    {
      file: path.join(root, "client", "index.ts"),
      text: "ClientOptions",
    },
    {
      file: path.join(root, "client", "types.gen.ts"),
      text: "export interface Config",
    },
    {
      file: path.join(root, "sdk.gen.ts"),
      text: "export class OpenCorvusClient",
    },
  ]

  for (let attempt = 1; attempt <= 50; attempt++) {
    const ready = await Promise.all(
      checks.map(async (check) => {
        const content = await fs.readFile(check.file, "utf8").catch(() => "")
        return content.includes(check.text)
      }),
    )
    if (ready.every(Boolean)) return
    await Bun.sleep(100)
  }

  throw new Error("SDK generation did not materialize the expected client exports")
}

type OpenApiOperation = {
  operationId?: string
  "x-opencorvus-required-request-identity"?: boolean
  parameters?: Array<{ name?: string; in?: string }>
  requestBody?: {
    required?: boolean
    content?: Record<string, { schema?: { required?: unknown; properties?: Record<string, unknown> } }>
  }
}

type OpenApiSpec = {
  paths?: Record<string, Record<string, OpenApiOperation>>
}

function camelCaseIdentifier(value: string): string {
  return value.replace(/_([a-zA-Z0-9])/g, (_match, character: string) => character.toUpperCase())
}

function methodNameFromOperationID(operationID: string): string {
  const parts = operationID.split(".")
  return camelCaseIdentifier(parts[parts.length - 1] || operationID)
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function sdkBodyBindingKeys(block: string, field: string): string[] {
  const keys: string[] = []
  const bindingPattern = /\{\s*in:\s*"body",\s*key:\s*"([^"]+)"(?:,\s*map:\s*"([^"]+)")?\s*,?\s*\}/gs
  let match: RegExpExecArray | null
  while ((match = bindingPattern.exec(block))) {
    const key = match[1]
    const mapped = match[2]
    if (key === field || mapped === field) keys.push(key)
  }
  return keys
}

async function requireFlatSdkBodyFieldsFromOpenApi(input: { openapiPath: string; sdkPath: string }) {
  const spec = (await Bun.file(input.openapiPath).json()) as OpenApiSpec
  const sdkPath = input.sdkPath
  let source = await Bun.file(sdkPath).text()

  for (const [routePath, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const operation of Object.values(pathItem)) {
      const operationID = operation.operationId
      const schema = operation.requestBody?.content?.["application/json"]?.schema
      const requiredFields = Array.isArray(schema?.required)
        ? schema.required.filter((field): field is string => typeof field === "string")
        : []
      if (!operationID || operation.requestBody?.required !== true || requiredFields.length === 0) continue

      const methodName = methodNameFromOperationID(operationID)
      const methodPattern = new RegExp(`\\n  public ${escapeRegex(methodName)}<`, "g")
      let match: RegExpExecArray | null
      while ((match = methodPattern.exec(source))) {
        const start = match.index
        const rest = source.slice(start + 1)
        const nextMethod = rest.search(/\n  public \w+</)
        const nextClass = rest.search(/\n}\n\nexport class /)
        const endCandidates = [nextMethod, nextClass].filter((value) => value > 0)
        const end = endCandidates.length ? start + 1 + Math.min(...endCandidates) : source.length
        let block = source.slice(start, end)
        if (!block.includes(`url: "${routePath}"`)) continue

        let changed = false
        let hasRequiredBodyBinding = false
        for (const field of requiredFields) {
          const bodyBindingKeys = sdkBodyBindingKeys(block, field)
          if (bodyBindingKeys.length === 0) continue
          hasRequiredBodyBinding = true
          for (const bodyBindingKey of bodyBindingKeys) {
            const fieldPattern = new RegExp(`(\\n\\s*)(${escapeRegex(bodyBindingKey)})(\\?:)`, "g")
            block = block.replace(fieldPattern, (_match, indent: string, key: string) => {
              changed = true
              return `${indent}${key}:`
            })
          }
        }
        if (hasRequiredBodyBinding) {
          block = block.replace(/(\n\s*parameters)\?:\s*(\{)/, (_match, prefix: string, open: string) => {
            changed = true
            return `${prefix}: ${open}`
          })
        }
        if (changed) {
          source = `${source.slice(0, start)}${block}${source.slice(end)}`
        }
        break
      }
    }
  }

  await writeFileWithRetry(sdkPath, source)
}

function sdkBindingKeyForIdentityCarrier(block: string, location: "body" | "headers", name: string): string | undefined {
  const bindingPattern = /\{\s*in:\s*"(body|headers)",\s*key:\s*"([^"]+)"(?:,\s*map:\s*"([^"]+)")?\s*,?\s*\}/gs
  let match: RegExpExecArray | null
  while ((match = bindingPattern.exec(block))) {
    if (match[1] !== location) continue
    const key = match[2]
    const mapped = match[3]
    if (key === name || mapped === name) return key
  }
  return undefined
}

export async function requireFlatSdkRequestIdentityFromOpenApi(input: { openapiPath: string; sdkPath: string }) {
  const spec = (await Bun.file(input.openapiPath).json()) as OpenApiSpec
  const sdkPath = input.sdkPath
  let source = await Bun.file(sdkPath).text()

  for (const [routePath, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [httpMethod, operation] of Object.entries(pathItem)) {
      const operationID = operation.operationId
      if (!operationID || operation["x-opencorvus-required-request-identity"] !== true) continue

      const methodName = methodNameFromOperationID(operationID)
      const methodPattern = new RegExp(`\\n  public ${escapeRegex(methodName)}<`, "g")
      let match: RegExpExecArray | null
      let applied = false
      while ((match = methodPattern.exec(source))) {
        const start = match.index
        const rest = source.slice(start + 1)
        const nextMethod = rest.search(/\n  public \w+</)
        const nextClass = rest.search(/\n}\n\nexport class /)
        const endCandidates = [nextMethod, nextClass].filter((value) => value > 0)
        const end = endCandidates.length ? start + 1 + Math.min(...endCandidates) : source.length
        let block = source.slice(start, end)
        if (!block.includes(`url: "${routePath}"`) || !block.includes(`.${httpMethod.toLowerCase()}<`)) continue

        const carrierKeys: string[] = []
        const bodyProps = operation.requestBody?.content?.["application/json"]?.schema?.properties
        if (bodyProps && "requestID" in bodyProps) {
          const bodyKey = sdkBindingKeyForIdentityCarrier(block, "body", "requestID")
          if (bodyKey) carrierKeys.push(bodyKey)
        }
        for (const parameter of operation.parameters ?? []) {
          if (parameter.in !== "header" || !parameter.name) continue
          if (
            parameter.name !== "Idempotency-Key" &&
            parameter.name !== "X-Request-Id" &&
            parameter.name !== "x-opencorvus-request-id"
          )
            continue
          const headerKey = sdkBindingKeyForIdentityCarrier(block, "headers", parameter.name)
          if (headerKey && !carrierKeys.includes(headerKey)) carrierKeys.push(headerKey)
        }
        if (carrierKeys.length === 0) {
          throw new Error(`No SDK identity carriers found for ${operationID} (${httpMethod.toUpperCase()} ${routePath})`)
        }
        const union = carrierKeys
          .map((key) => `{ ${/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)}: string }`)
          .join(" | ")
        const updated = block.replace(
          /(\n\s*parameters)\??:\s*(\{[\s\S]*?\n\s*\})(,\n\s*options\?:)/,
          (_whole, paramHead: string, paramObject: string, tail: string) =>
            `${paramHead}: (${paramObject}) & (${union})${tail}`,
        )
        if (updated === block) {
          throw new Error(`Failed to tighten required request identity parameters for ${operationID}`)
        }
        source = `${source.slice(0, start)}${updated}${source.slice(end)}`
        applied = true
        break
      }
      if (!applied) {
        throw new Error(`Could not locate SDK method ${methodName} for ${operationID} (${routePath})`)
      }
    }
  }

  await writeFileWithRetry(sdkPath, source)
}

export async function generatedRoutePolicySource() {
  const block = (await fs.readFile(routePolicySourcePath, "utf8")).trim()
  // Retain the public protocol entry point in the generated attribution.
  return (
    `// Auto-generated from ${routePolicySource} by script/build.ts.\n` +
    "// Do not edit - regenerate via `bun run build`.\n\n" +
    `${block}\n`
  )
}

async function generatedPlatformArtifactToolIDsSource() {
  const source = await fs.readFile(path.resolve(repositoryRoot, platformArtifactToolIDsSource), "utf8")
  const firstExport = source.indexOf("export const ")
  if (firstExport < 0) {
    throw new Error("platform Artifact tool ID source does not contain exported constants")
  }
  return (
    `// Auto-generated from ${platformArtifactToolIDsSource}.\n` +
    "// Do not edit - regenerate via `bun run build`.\n\n" +
    source.slice(firstExport)
  )
}

function generatedDefaults(serverDefaults: { host: string; port: number }) {
  return (
    `// Auto-generated from packages/opencorvus/server-defaults.json by script/build.ts.\n` +
    `// Do not edit — regenerate via \`bun run build\`.\n\n` +
    `export const DEFAULT_SERVER_HOST = ${JSON.stringify(serverDefaults.host)}\n` +
    `export const DEFAULT_SERVER_PORT = ${serverDefaults.port}\n` +
    `export const DEFAULT_SERVER_URL = \`http://\${DEFAULT_SERVER_HOST}:\${DEFAULT_SERVER_PORT}\`\n`
  )
}

const generate = async (input: string, output: string, defaultBaseUrl: string) =>
  createClient({
    input,
    output: {
      path: output,
      tsConfigPath: path.join(dir, "tsconfig.json"),
      clean: true,
      fileName: { suffix: ".gen" },
    },
    plugins: [
      {
        name: "@hey-api/typescript",
        exportFromIndex: false,
        "~resolvers": {
          string(ctx) {
            if (ctx.schema.format !== "binary") return
            return ctx.$.type.or(ctx.$.type("globalThis").attr("Blob"), ctx.$.type("globalThis").attr("File"))
          },
          // @hey-api/shared parses OpenAPI 3.1 `prefixItems` + open-ended `items`
          // into a `tuple` with `items = [...prefixItems, restItem]` and no `maxItems`.
          // Emit a TypeScript variadic rest tuple `[T0, ..., ...Array<TRest>]`
          // instead of a fixed-length tuple `[T0, TRest]`.
          tuple(ctx) {
            const { schema, plugin, walk } = ctx
            if (
              schema.const !== undefined ||
              schema.maxItems !== undefined ||
              schema.minItems === undefined ||
              !schema.items ||
              schema.items.length !== schema.minItems + 1
            ) {
              return
            }
            const itemTypes = schema.items.map((item) => walk(item, { path: ctx.path, plugin }).type)
            const prefixTypes = itemTypes.slice(0, -1)
            const restType = itemTypes[itemTypes.length - 1]
            const restArrayAst = ctx.$.type("Array").generic(restType).toAst() as ts.TypeNode
            const restElement = ts.factory.createRestTypeNode(restArrayAst)
            return ctx.$.type.tuple(...prefixTypes, restElement as unknown as Parameters<typeof ctx.$.type.tuple>[number])
          },
        },
      },
      {
        name: "@hey-api/sdk",
        exportFromIndex: false,
        auth: false,
        paramsStructure: "flat",
        operations: {
          strategy: "single",
          containerName: "OpenCorvusClient",
          methods: "instance",
        },
      },
      {
        name: "@hey-api/client-fetch",
        exportFromIndex: false,
        baseUrl: defaultBaseUrl,
      },
    ],
  })

// The pinned parameter template mistakes opaque bodies for empty placeholder
// objects. Only its own unpopulated body can be removed after binding.
export function patchGeneratedParams(source: string) {
  const cleanup =
    /const stripEmptySlots = \(params: Params\) => \{\s*for \(const \[slot, value\] of Object\.entries\(params\)\) \{/
  const initialization = /const map = buildKeyMap\(fields\);?/
  const invocation = /stripEmptySlots\(params\);?/
  if (
    ![cleanup, initialization, invocation].every(
      (pattern) => [...source.matchAll(new RegExp(pattern, "g"))].length === 1,
    )
  ) {
    throw new Error("SDK parameter template changed; review request body and directory binding before generating")
  }
  return source
    .replace(
      cleanup,
      `const stripEmptySlots = (params: Params, initialBody: unknown) => {
  for (const [slot, value] of Object.entries(params)) {
    if (slot === "body" && value !== initialBody) continue`,
    )
    .replace(
      initialization,
      `const initialBody = params.body
  const map = buildKeyMap(fields)`,
    )
    .replace(
      invocation,
      String.raw`// Fetch headers require ByteString values. Resolve the selector before
  // constructing Headers, with an explicit non-blank query taking precedence.
  for (const [key, value] of Object.entries(params.headers)) {
    if (key.toLowerCase() !== "x-opencorvus-directory" || typeof value !== "string") continue
    const existingQuery = typeof params.query.directory === "string" ? params.query.directory : undefined
    if (existingQuery?.trim()) {
      delete params.headers[key]
      continue
    }
    if (!value.trim()) continue
    if (existingQuery === undefined && !/[^\x00-\xff]/.test(value)) continue
    params.query.directory = value
    delete params.headers[key]
  }
  stripEmptySlots(params, initialBody)`,
    )
}

// Apply transport fixes to the pinned fetch template before compiling and publishing it.
async function patchGeneratedTransport(output: string, openapiPath: string) {
  const params = path.join(output, "core", "params.gen.ts")
  await fs.writeFile(params, patchGeneratedParams(await fs.readFile(params, "utf8")))
  const file = path.join(output, "core", "serverSentEvents.gen.ts")
  await fs.writeFile(file, patchTransportTemplate("events", await fs.readFile(file, "utf8")))
  const fetchClient = path.join(output, "client", "client.gen.ts")
  await fs.writeFile(fetchClient, patchTransportTemplate("fetch", await fs.readFile(fetchClient, "utf8")))
  const utilsClient = path.join(output, "client", "utils.gen.ts")
  await fs.writeFile(utilsClient, patchTransportTemplate("utils", await fs.readFile(utilsClient, "utf8")))
  const requestTypes = path.join(output, "client", "types.gen.ts")
  await fs.writeFile(requestTypes, patchTransportTemplate("requestTypes", await fs.readFile(requestTypes, "utf8")))

  // Raw-file endpoints retain the uploaded or resource Content-Type (e.g. text/plain)
  // while declaring format: "binary" (Blob | File) in OpenAPI. Force blob decoding
  // from the OpenAPI contract so every raw-file operation honors its generated type.
  const spec = JSON.parse(await fs.readFile(openapiPath, "utf8")) as {
    paths?: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: { type?: string; format?: string } }> }> }>>
  }
  const binaryDownloadOperations = new Set<string>()
  const notModifiedOperations = new Set<string>()
  for (const [routePath, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, op] of Object.entries(methods ?? {})) {
      if (op?.responses?.["304"]) {
        notModifiedOperations.add(`${method.toLowerCase()} ${routePath}`)
      }
      const content = op?.responses?.["200"]?.content
      if (!content) continue
      const entries = Object.values(content)
      if (entries.length > 0 && entries.every((entry) => entry?.schema?.type === "string" && entry?.schema?.format === "binary")) {
        binaryDownloadOperations.add(`${method.toLowerCase()} ${routePath}`)
      }
    }
  }
  if (
    !binaryDownloadOperations.has("post /task/{taskID}/artifact-read") ||
    !binaryDownloadOperations.has("get /channel/attachment/{id}") ||
    !binaryDownloadOperations.has("get /attachment/{projectID}/{name}")
  ) {
    throw new Error("Review generated binary download operations in OpenAPI")
  }
  if (
    !notModifiedOperations.has("get /attachment/{projectID}/{name}") ||
    !notModifiedOperations.has("get /task/{taskID}/board")
  ) {
    throw new Error("Review generated 304 Not Modified operations in OpenAPI")
  }
  const sdk = path.join(output, "sdk.gen.ts")
  let client = await fs.readFile(sdk, "utf8")
  client = patchGeneratedSdkHeaders(client)
  for (const operation of [...notModifiedOperations].sort()) {
    const space = operation.indexOf(" ")
    const method = operation.slice(0, space)
    const routePath = operation.slice(space + 1)
    const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const pattern = new RegExp(
      `(\\.${method}<\\s*)([A-Za-z0-9_]+)(,\\s*[A-Za-z0-9_]+,\\s*ThrowOnError\\s*>\\(\\{\\s*url:\\s*['"]${escaped}['"],)`,
      "g",
    )
    const matches = [...client.matchAll(pattern)]
    if (matches.length !== 1) {
      throw new Error(`Expected 1 SDK call site for 304 Not Modified route ${method.toUpperCase()} ${routePath}, found ${matches.length}`)
    }
    client = client.replace(pattern, "$1$2 & { 304: undefined }$3\nallowNotModified: true,")
  }
  for (const operation of [...binaryDownloadOperations].sort()) {
    const space = operation.indexOf(" ")
    const method = operation.slice(0, space)
    const routePath = operation.slice(space + 1)
    const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const pattern = new RegExp(`\\.${method}<[^>]*>\\(\\{\\s*url:\\s*['"]${escaped}['"],`, "g")
    const matches = [...client.matchAll(pattern)]
    if (matches.length !== 1) {
      throw new Error(`Expected 1 SDK call site for binary download route ${method.toUpperCase()} ${routePath}, found ${matches.length}`)
    }
    client = client.replace(pattern, '$&\nparseAs: "blob",')
  }
  await fs.writeFile(sdk, client)
}

export function patchGeneratedSdkHeaders(source: string): string {
  const importPattern = /import \{\s*buildClientParams,/g
  if ([...source.matchAll(importPattern)].length !== 1) {
    throw new Error("SDK template import changed; review mergeHeaders import injection")
  }
  let patched = source.replace(importPattern, "import { buildClientParams, mergeHeaders,")
  const headerSpreadPattern =
    /headers:\s*\{\s*['"]Content-Type['"]:\s*(['"][^'"]+['"]),\s*\.\.\.options\?\.headers,\s*\.\.\.params\.headers,?\s*\}/g
  if ([...patched.matchAll(headerSpreadPattern)].length === 0) {
    throw new Error("SDK template header spread pattern changed; review mergeHeaders generation")
  }
  patched = patched.replace(
    headerSpreadPattern,
    'headers: mergeHeaders({ "Content-Type": $1 }, options?.headers, params.headers)',
  )
  // Operations without a literal Content-Type (such as GET/DELETE with typed
  // header params like `x-opencorvus-directory`) previously spread `...params`
  // after `...options`, clobbering `options.headers` (e.g. `If-None-Match`).
  // Note: @hey-api/openapi-ts emits `...params` WITHOUT a trailing comma
  // before Prettier formats the file, so match an optional comma.
  const bareParamsPattern = /(\.\.\.options,\s*\.\.\.params),?(?=\s*\})/g
  if ([...patched.matchAll(bareParamsPattern)].length === 0) {
    throw new Error("SDK template bare ...options/...params pattern changed; review mergeHeaders generation")
  }
  patched = patched.replace(bareParamsPattern, "$1,\n      headers: mergeHeaders(options?.headers, params.headers),")
  if (/\.\.\.options\?\.headers/.test(patched)) {
    throw new Error("Unexpected remaining ...options?.headers spread in generated sdk.gen.ts")
  }
  if (/(\.\.\.options,\s*\.\.\.params),?(?=\s*\})/.test(patched)) {
    throw new Error("Unexpected unmerged ...options/...params call site in generated sdk.gen.ts")
  }
  return patched
}

export function patchTransportTemplate(kind: "events" | "fetch" | "utils" | "requestTypes", source: string) {
  function replace(pattern: RegExp, replacement: string) {
    if ([...source.matchAll(new RegExp(pattern, "g"))].length !== 1) {
      throw new Error(kind + " template changed, review transport ownership: " + pattern.source)
    }
    source = source.replace(pattern, replacement)
  }

  if (kind === "utils") {
    replace(
      /export const mergeHeaders = \(/,
      `const unicodeDirectoryHeaders = new WeakMap<Headers, string | null>()

export const getUnicodeDirectoryHeader = (headers: unknown): string | undefined => {
  if (!(headers instanceof Headers)) return undefined
  const value = unicodeDirectoryHeaders.get(headers)
  return typeof value === "string" ? value : undefined
}

export const mergeHeaders = (`,
    )
    replace(
      /const mergedHeaders = new Headers\(\);?\s*for \(const header of headers\) \{/,
      `const mergedHeaders = new Headers()
  let pendingDirectory: string | null | undefined
  for (const header of headers) {`,
    )
    replace(
      /const iterator = header instanceof Headers \? headersEntries\(header\) : Object\.entries\(header\);?\s*for \(const \[key, value\] of iterator\) \{\s*if \(value === null\) \{\s*mergedHeaders\.delete\(key\);?\s*\} else if \(Array\.isArray\(value\)\) \{\s*for \(const v of value\) \{\s*mergedHeaders\.append\(key, v as string\);?\s*\}\s*\} else if \(value !== undefined\) \{\s*(?:\/\/[^\n]*\n\s*)*mergedHeaders\.set\(\s*key,\s*typeof value === ['"]object['"] \? JSON\.stringify\(value\) : \(value as string\),?\s*\);?\s*\}\s*\}/,
      `if (header instanceof Headers) {
      const inheritedDirectory = unicodeDirectoryHeaders.get(header)
      if (inheritedDirectory !== undefined) {
        mergedHeaders.delete("x-opencorvus-directory")
        pendingDirectory = inheritedDirectory
      }
    }
    const iterator: Array<[string, unknown]> =
      header instanceof Headers
        ? headersEntries(header)
        : Array.isArray(header)
          ? (header as Array<[string, string]>)
          : Object.entries(header)
    const seenKeys = new Set<string>()

    for (const [key, value] of iterator) {
      const normalizedKey = key.toLowerCase()
      if (normalizedKey === "x-opencorvus-directory") {
        if (value === null) {
          mergedHeaders.delete(key)
          seenKeys.delete(normalizedKey)
          pendingDirectory = null
          continue
        }
        if (value !== undefined && !Array.isArray(value)) {
          const serialized = typeof value === "object" ? JSON.stringify(value) : String(value)
          if (/[^\\x00-\\xff]/.test(serialized)) {
            mergedHeaders.delete(key)
            seenKeys.delete(normalizedKey)
            pendingDirectory = serialized
            continue
          }
          pendingDirectory = undefined
        }
      }
      if (value === null) {
        mergedHeaders.delete(key)
        seenKeys.delete(normalizedKey)
      } else if (Array.isArray(value)) {
        if (!seenKeys.has(normalizedKey)) {
          mergedHeaders.delete(key)
          seenKeys.add(normalizedKey)
        }
        for (const v of value) {
          mergedHeaders.append(key, v as string)
        }
      } else if (value !== undefined) {
        const serialized = typeof value === "object" ? JSON.stringify(value) : String(value)
        if (seenKeys.has(normalizedKey)) {
          mergedHeaders.append(key, serialized)
        } else {
          mergedHeaders.set(key, serialized)
          seenKeys.add(normalizedKey)
        }
      }
    }`,
    )
    replace(
      /return mergedHeaders;?\s*\};/,
      `if (pendingDirectory !== undefined) {
    unicodeDirectoryHeaders.set(mergedHeaders, pendingDirectory)
  }
  return mergedHeaders
};`,
    )
    return source
  }

  if (kind === "requestTypes") {
    replace(/\|\s*['"]sseMaxRetryAttempts['"]/, '$& | "sseAllowReplay"')
    replace(/security\?: ReadonlyArray<Auth>;?/, "$&\n  allowNotModified?: boolean;")
    return source
  }

  if (kind === "fetch") {
    replace(/body\?: any\b/, 'body?: RequestInit["body"]')
    replace(/headers: ReturnType<typeof mergeHeaders>/, 'duplex?: "half"; $&')
    // Keep the caller's headers and serializers separate from JSON defaults,
    // including updates made via setConfig. Decide defaults per request.
    replace(
      /let _config = mergeConfigs\(createConfig\(\), config\)/,
      `const { headers: jsonHeaders, bodySerializer: jsonSerializer, ...defaults } = createConfig()
  let _config = mergeConfigs(defaults, config)`,
    )
    replace(
      /if \(opts\.body !== undefined && opts\.bodySerializer\) \{\s*opts\.serializedBody = opts\.bodySerializer\(opts\.body\) as string \| undefined;?\s*\}/,
      `if (opts.body !== undefined) {
      const mediaType = opts.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase()
      const subtype = mediaType?.split("/")[1]
      const raw =
        (typeof Blob !== "undefined" && opts.body instanceof Blob) ||
        opts.body instanceof ArrayBuffer ||
        ArrayBuffer.isView(opts.body) ||
        (typeof FormData !== "undefined" && opts.body instanceof FormData) ||
        (typeof URLSearchParams !== "undefined" && opts.body instanceof URLSearchParams) ||
        (typeof ReadableStream !== "undefined" && opts.body instanceof ReadableStream) ||
        (typeof opts.body === "string" && mediaType && subtype !== "json" && !subtype?.endsWith("+json"))
      if (opts.bodySerializer === undefined) {
        opts.bodySerializer = _config.bodySerializer === undefined ? (raw ? null : jsonSerializer) : _config.bodySerializer
      }
      if (opts.bodySerializer) {
        if (!raw) opts.headers = mergeHeaders(jsonHeaders, opts.headers)
        opts.serializedBody = opts.bodySerializer(opts.body) as string | undefined
      }
    }`,
    )
    replace(
      /const requestInit: ReqInit = \{/,
      'const body = getValidRequestBody(opts) as RequestInit["body"]\n      const requestInit: ReqInit = {',
    )
    replace(
      /body: getValidRequestBody\(opts\),/,
      'body,\n        ...(typeof ReadableStream !== "undefined" && body instanceof ReadableStream ? { duplex: "half" as const } : {}),',
    )
    replace(
      /if \(response\.ok\) \{/,
      `if (response.status === 304 && opts.allowNotModified) {
        return opts.responseStyle === "data"
          ? undefined
          : {
              data: undefined,
              ...result,
            }
      }

      if (response.ok) {`,
    )
    replace(/let emptyData: any\b/, "let emptyData: unknown")
    replace(
      /let emptyData: unknown;\s*switch \(parseAs\) \{/,
      `let emptyData: unknown
          if (response.status === 204 && opts.parseAs === "auto" && !response.headers.get("Content-Type")) {
            emptyData = undefined
          } else switch (parseAs) {`,
    )
    replace(/let data: any\b/, "let data: unknown")
    // The operation-specific response type is known only to the generated caller.
    replace(
      /const request: Client\[['"]request['"]\] = async \(options\) => \{/,
      "const request = (async (options: RequestOptions) => {",
    )
    replace(/\};?\s*(?=const makeMethodFn =)/, '}) as Client["request"]\n\n  ')
    return source
  }

  replace(
    /sseMaxRetryAttempts\?: number;?/,
    `$&
    /** Only opt in when the caller can safely replay a non-read submission. */
    sseAllowReplay?: boolean;`,
  )
  replace(/sseMaxRetryAttempts,/, "sseMaxRetryAttempts, sseAllowReplay,")
  // A 307/308 redirect can replay a submission within the very first fetch.
  replace(
    /redirect: ['"]follow['"],\s*\.\.\.options,/,
    `...options,
    redirect: (options.method ?? "GET") === "GET" || sseAllowReplay === true ? options.redirect ?? "follow" : "manual",`,
  )
  replace(
    /const sleep = [\s\S]*?(?=const createStream =)/,
    `function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return resolve()
      let timer: ReturnType<typeof setTimeout> | undefined
      function cleanup() {
        signal.removeEventListener("abort", done)
        if (timer !== undefined) clearTimeout(timer)
      }
      function done() {
        cleanup()
        resolve()
      }
      signal.addEventListener("abort", done, { once: true })
      if (sseSleepFn) {
        Promise.resolve().then(() => signal.aborted ? undefined : sseSleepFn(ms))
          .then(done, error => { cleanup(); reject(error) })
      } else {
        timer = setTimeout(done, ms)
      }
    })
  }

  `,
  )
  // Inline the transport's byte reader so the published SDK stays self-contained.
  const framing = readFileSync(path.join(path.dirname(routePolicySourcePath), "stream-event.ts"), "utf8").replace(
    /^export /gm,
    "",
  )
  replace(
    /const headers =[\s\S]*?(?=try \{\s*const requestInit)/,
    `const headers = new Headers(options.headers)
    if (lastEventId === "") headers.delete("Last-Event-ID")
    else if (lastEventId !== undefined) headers.set("Last-Event-ID", lastEventId)
    // Only a failed fetch or body read can reconnect. User hooks and yielded
    // iterator errors must propagate to the consumer unchanged.
    let transport = false
    let retryable = false
    `,
  )
  replace(
    /const response = await _fetch\(request\);?\s*if \(!response\.ok\) throw new Error\([^\n]+\);?/,
    `const readOnly = (options.method ?? "GET") === "GET" && request.method === "GET"
    retryable = (readOnly || sseAllowReplay === true)
      && (sseMaxRetryAttempts === undefined || attempt < sseMaxRetryAttempts)
    transport = true
    const response = await _fetch(request)
    if (!response.ok) {
      retryable = retryable && (response.status === 408 || response.status === 429 || response.status >= 500)
      const error = new Error("SSE failed: " + response.status + " " + response.statusText)
      let body: unknown
      if (retryable && !response.headers.has("content-type") && !response.headers.has("content-length")) {
        // A reconnecting read can receive an unframed, still-open gateway stream.
        await response.body?.cancel()
      } else {
        const raw = await response.text()
        try { body = JSON.parse(raw) } catch { body = raw }
      }
      throw Object.assign(error, { status: response.status, body, response })
    }
    transport = false`,
  )
  replace(
    /const reader = response\.body[\s\S]*?(?=signal\.addEventListener\(['"]abort['"], abortHandler)/,
    `const reader = response.body.getReader()
    const read = createEventReader()
    let candidate = lastEventId
    let cancellation: Promise<void> | undefined
    const abortHandler = () => {
      cancellation ??= reader.cancel().catch(() => {})
    }
    `,
  )
  replace(
    /const \{ done, value \} = await reader\.read\(\)[\s\S]*?(?=signal\.removeEventListener\(['"]abort['"], abortHandler)/,
    `if (signal.aborted) return
    transport = true
    const { done, value } = await reader.read()
    transport = false
    if (signal.aborted) return
    for (const frame of read(done ? undefined : value)) {
      if (signal.aborted) return
      candidate = frame.id ?? candidate
      retryDelay = frame.retry ?? retryDelay
      if (frame.data === undefined) continue
      let data: unknown = frame.data
      try {
        data = JSON.parse(frame.data)
      } catch {
        // Plain text is valid event data.
      }
      if (responseValidator) await responseValidator(data)
      if (responseTransformer) data = await responseTransformer(data)
      if (signal.aborted) return
      await onSseEvent?.({ data, event: frame.event, id: candidate, retry: retryDelay })
      yield data as (TData extends Record<string, unknown> ? TData[keyof TData] : TData)
      lastEventId = candidate
    }
    if (done) break
    }
    } finally {
    `,
  )
  replace(
    /signal\.removeEventListener\(['"]abort['"], abortHandler\);?\s*reader\.releaseLock\(\);?/,
    `signal.removeEventListener("abort", abortHandler)
    abortHandler()
    await cancellation
    reader.releaseLock()`,
  )
  replace(
    /\/\/ connection failed or aborted[\s\S]*?(?=\/\/ exponential backoff)/,
    `if (!transport) throw error
    if (signal.aborted) return
    await onSseError?.(error)
    if (!retryable) throw error

    `,
  )
  replace(/await sleep\(backoff\)/, "await sleep(backoff, signal)")
  source += "\n// Generated from transport-protocol/src/stream-event.ts\n" + framing
  return source
}

// Keep the distributed authoring SDK independent of the host module graph.
async function projectWorkerTemplates(source: string) {
  const { RUNTIME_TEMPLATE_IDS } = await import("../../../opencorvus/src/agent/runtime-template-id.js")
  const slot = /const workerTemplates: ReadonlySet<string> = new Set\(\[[^\]]*\]\)/g
  if ([...source.matchAll(slot)].length !== 1)
    throw new Error("Review the worker template inventory in expert-squad/files.ts")
  const ids = RUNTIME_TEMPLATE_IDS.map((id) => "  " + JSON.stringify(id) + ",").join("\n")
  return source.replace(slot, `const workerTemplates: ReadonlySet<string> = new Set([\n${ids}\n])`)
}

const transactionRelative = ".tmp-sdk-build"
const transactionRoot = path.join(dir, transactionRelative)
const transactionSrc = path.join(transactionRoot, "src")
const transactionGen = path.join(transactionSrc, "gen")
const transactionOpenapi = path.join(transactionRoot, "openapi.json")
const transactionDefaults = path.join(transactionSrc, "defaults.ts")
const transactionRoutePolicy = path.join(transactionSrc, "route-policy.ts")
const transactionPlatformArtifactToolIDs = path.join(transactionSrc, "platform-artifact-tool-ids.ts")
const transactionAuthoringFiles = path.join(transactionSrc, "expert-squad", "files.ts")
const transactionTsconfig = path.join(transactionRoot, "tsconfig.json")
const transactionDist = path.join(transactionRoot, "dist")

if (import.meta.main) {
  process.chdir(dir)

  await replaceGeneratedArtifactsAfterSuccessfulBuild({
    packageRoot: sdkRoot,
    stagingRelative: "js/.tmp-sdk-artifacts",
    artifacts: [
      { stagingRelative: "dist", targetRelative: "js/dist", kind: "directory" },
      { stagingRelative: "gen", targetRelative: "js/src/gen", kind: "directory" },
      { stagingRelative: "defaults.ts", targetRelative: "js/src/defaults.ts", kind: "file" },
      { stagingRelative: "route-policy.ts", targetRelative: "js/src/route-policy.ts", kind: "file" },
      { stagingRelative: "authoring-files.ts", targetRelative: "js/src/expert-squad/files.ts", kind: "file" },
      {
        stagingRelative: "platform-artifact-tool-ids.ts",
        targetRelative: "js/src/platform-artifact-tool-ids.ts",
        kind: "file",
      },
      { stagingRelative: "openapi.json", targetRelative: "openapi.json", kind: "file" },
    ],
    build: async (stagingRoot) => {
      // The existing generation lock must own shared compilation scratch as well
      // as publication: another build's cleanup otherwise deletes this one's dist.
      await rmWithinPackage(transactionRelative, { recursive: true })
      try {
        const serverDefaults: { host: string; port: number } = await Bun.file(defaultsPath).json()
        const generatedRoutePolicy = await generatedRoutePolicySource()
        const generatedPlatformArtifactToolIDs = await generatedPlatformArtifactToolIDsSource()
        const generatedOpenapi = await $`bun --conditions=source ./script/generate-openapi.ts`
          .cwd(path.resolve(dir, "../../opencorvus"))
          .text()
        await fs.cp(path.join(dir, "src"), transactionSrc, { recursive: true, force: true })
        await fs.copyFile(path.join(dir, "tsconfig.json"), transactionTsconfig)
        await writeFileWithRetry(transactionDefaults, generatedDefaults(serverDefaults))
        await writeFileWithRetry(transactionRoutePolicy, generatedRoutePolicy)
        await writeFileWithRetry(transactionPlatformArtifactToolIDs, generatedPlatformArtifactToolIDs)
        const authoringFiles = await projectWorkerTemplates(await fs.readFile(transactionAuthoringFiles, "utf8"))
        await writeFileWithRetry(transactionAuthoringFiles, authoringFiles)
        await writeFileWithRetry(transactionOpenapi, generatedOpenapi)
        await generate(transactionOpenapi, transactionGen, `http://${serverDefaults.host}:${serverDefaults.port}`)
        await waitForGeneratedClient(transactionGen)
        await patchGeneratedTransport(transactionGen, transactionOpenapi)

        const prettierBin = await Bun.resolve("prettier/bin/prettier.cjs", dir)
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            await $`bun ${prettierBin} --config ${path.join(repositoryRoot, "package.json")} --write ${transactionSrc}`
            break
          } catch (error) {
            if (attempt === 5) throw error
            Bun.gc(true)
            await Bun.sleep(500 * attempt)
          }
        }
        await requireFlatSdkBodyFieldsFromOpenApi({
          openapiPath: transactionOpenapi,
          sdkPath: path.join(transactionGen, "sdk.gen.ts"),
        })
        await requireFlatSdkRequestIdentityFromOpenApi({
          openapiPath: transactionOpenapi,
          sdkPath: path.join(transactionGen, "sdk.gen.ts"),
        })
        await $`bun tsc --project ${transactionTsconfig}`
        await fs.cp(transactionDist, path.join(stagingRoot, "dist"), { recursive: true, force: true })
        await fs.cp(transactionGen, path.join(stagingRoot, "gen"), { recursive: true, force: true })
        await fs.copyFile(transactionDefaults, path.join(stagingRoot, "defaults.ts"))
        await fs.copyFile(transactionRoutePolicy, path.join(stagingRoot, "route-policy.ts"))
        await fs.copyFile(transactionAuthoringFiles, path.join(stagingRoot, "authoring-files.ts"))
        await fs.copyFile(transactionPlatformArtifactToolIDs, path.join(stagingRoot, "platform-artifact-tool-ids.ts"))
        await writeFileWithRetry(path.join(stagingRoot, "openapi.json"), generatedOpenapi)
      } catch (error) {
        await rmWithinPackage(transactionRelative, { recursive: true }).catch(() => undefined)
        throw error
      }
      await rmWithinPackage(transactionRelative, { recursive: true })
    },
  })
}
