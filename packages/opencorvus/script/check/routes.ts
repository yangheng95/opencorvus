#!/usr/bin/env bun
import path from "node:path"
import ts from "typescript"
import fs from "node:fs"
import {
  bootstrapIsolatedTestRuntime,
  isolatedTestChildEnvironment,
  removeIsolatedTestRuntime,
} from "@opencorvus-ai/util/test-runtime-environment"
import { extractSdkRoutesFromText } from "./sdk-route-extractor"

const ROOT = path.resolve(import.meta.dir, "..", "..")
const ROUTES_DIR = path.join(ROOT, "src", "server", "routes")
const SDK_OPENAPI = path.resolve(ROOT, "..", "sdk", "openapi.json")
const SDK_TS = path.resolve(ROOT, "..", "sdk", "js", "src", "gen", "sdk.gen.ts")
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"])
const OPENAPI_METHODS = new Set(["get", "post", "put", "patch", "delete"])
const RAW_RUNTIME_ROUTES_WITHOUT_OPENAPI = new Set(["GET /doc", "GET /ui"])

const RULES = {
  "no-database-use": "Move database operations into a service",
  "no-storage-db-import": "Only NotFoundError may be imported from storage/db",
  "no-sql-import": "Move SQL access into a service",
  "no-process-env": "Read configuration via Flag, Env.snapshot() or a service",
  "no-z-any": "Use z.unknown() or a named schema",
  "no-event-type-if-chain": "Register event handlers at the orchestrator layer",
  "shared-sse": "Use the shared server/sse wrappers inside a documented route",
}

const config = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"))
const { options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT)
if (errors.length)
  throw new Error(errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"))
const canonical = (file: string) =>
  ts.sys.useCaseSensitiveFileNames ? path.normalize(file) : path.normalize(file).toLowerCase()
const resolutionCache = ts.createModuleResolutionCache(ROOT, canonical, options)
const dbPath = canonical(path.join(ROOT, "src/storage/db.ts"))
const ssePath = canonical(path.join(ROOT, "src/server/sse.ts"))
const routeFiles = () => [...listFiles(ROUTES_DIR), path.join(ROOT, "src/quicknote/routes.ts")]

type Violation = {
  file: string
  line: number
  rule: string
  text: string
}

export type InventoryViolation = {
  rule: string
  entries: string[]
}

type OpenApiSpec = {
  paths?: Record<string, Record<string, unknown>>
}

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(p))
    else if (entry.isFile() && (p.endsWith(".ts") || p.endsWith(".tsx"))) out.push(p)
  }
  return out
}

function streamOperation(call: ts.CallExpression) {
  for (let node: ts.Node | undefined = call.parent; node; node = node.parent) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) continue
    const method = node.expression.name.text
    if (!OPENAPI_METHODS.has(method)) continue
    for (const arg of node.arguments) {
      if (!ts.isCallExpression(arg) || !ts.isIdentifier(arg.expression) || arg.expression.text !== "describeRoute")
        continue
      const description = arg.arguments[0]
      if (!description || !ts.isObjectLiteralExpression(description)) continue
      for (const prop of description.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          prop.name.getText() === "operationId" &&
          ts.isStringLiteralLike(prop.initializer)
        )
          return `${method.toUpperCase()} ${prop.initializer.text}`
      }
    }
  }
}

export function inspectRouteSource(file: string, content: string) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true)
  const violations: Violation[] = []
  const streams = new Set<string>()
  const wrappers = new Set<string>()
  const databases = new Set(["Database"])
  function report(node: ts.Node, rule: keyof typeof RULES) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart())
    violations.push({ file, line: line + 1, rule, text: node.getText().split("\n")[0].trim() })
  }

  function checkImport(node: ts.Node, specifier: ts.Expression) {
    if (!ts.isStringLiteralLike(specifier)) return
    const name = specifier.text
    const clause = ts.isImportDeclaration(node) ? node.importClause : undefined
    const bindings = clause?.namedBindings
    const imports = bindings && ts.isNamedImports(bindings) ? bindings.elements : undefined
    const importedName = (item: ts.ImportSpecifier) => (item.propertyName ?? item.name).text
    if (name === "hono/streaming" && (!imports || imports.some((item) => importedName(item) === "streamSSE")))
      report(node, "shared-sse")
    const resolved = ts.resolveModuleName(name, file, options, ts.sys, resolutionCache).resolvedModule
    if (!resolved) return
    const target = canonical(resolved.resolvedFileName)
    if (target.endsWith(".sql.ts")) report(node, "no-sql-import")
    if (target === dbPath) {
      if (clause?.name || !imports?.length || imports.some((item) => importedName(item) !== "NotFoundError"))
        report(node, "no-storage-db-import")
      for (const item of imports ?? []) {
        if (importedName(item) === "Database") databases.add(item.name.text)
      }
    }
    if (target === ssePath) {
      if (bindings && ts.isNamespaceImport(bindings)) {
        wrappers.add(`${bindings.name.text}.streamProjectSSE`)
        wrappers.add(`${bindings.name.text}.streamGlobalSSE`)
      }
      for (const item of imports ?? []) {
        if (["streamProjectSSE", "streamGlobalSSE"].includes(importedName(item))) wrappers.add(item.name.text)
      }
    }
  }

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier) checkImport(statement, statement.moduleSpecifier)
    }
    if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference))
      checkImport(statement, statement.moduleReference.expression)
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (
        (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) &&
        node.arguments[0]
      )
        checkImport(node, node.arguments[0])
      if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        const receiver = callee.expression.getText()
        const member = ts.isPropertyAccessExpression(callee) ? callee.name : callee.argumentExpression
        const name = ts.isIdentifier(member) || ts.isStringLiteralLike(member) ? member.text : undefined
        if (databases.has(receiver) && name && ["use", "transaction", "immediateTransaction"].includes(name))
          report(node, "no-database-use")
        if (receiver === "z" && name === "any") report(node, "no-z-any")
      }
      if (wrappers.size && wrappers.has(callee.getText())) {
        const operation = streamOperation(node)
        if (operation) streams.add(operation)
        else report(node, "shared-sse")
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "env" && node.expression.getText() === "process")
      report(node, "no-process-env")
    if (ts.isIfStatement(node) && ts.isBinaryExpression(node.expression)) {
      const { left, operatorToken, right } = node.expression
      if (
        ts.isIdentifier(left) &&
        operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        ts.isPropertyAccessExpression(right) &&
        right.name.text === "type" &&
        ts.isPropertyAccessExpression(right.expression) &&
        ts.isPropertyAccessExpression(right.expression.expression)
      )
        report(node, "no-event-type-if-chain")
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { violations, streams }
}

function scan(files: string[]) {
  const violations: Violation[] = []
  const streams = new Set<string>()
  for (const file of files) {
    const result = inspectRouteSource(file, fs.readFileSync(file, "utf8"))
    violations.push(...result.violations)
    for (const operation of result.streams) streams.add(operation)
  }
  return { violations, streams }
}

function normalizeRuntimePath(input: string) {
  const normalized = input.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => `{${name}}`).replace(/\/$/, "")
  return normalized || "/"
}

async function runtimeRoutes() {
  const { Server } = await import("../../src/server/server")
  const app = (await Server.routeInventoryApp()) as unknown as {
    routes: Array<{ method: string; path: string }>
  }
  const routes = new Set<string>()
  for (const route of app.routes) {
    if (!HTTP_METHODS.has(route.method)) continue
    if (route.path.includes("*")) continue
    const entry = `${route.method} ${normalizeRuntimePath(route.path)}`
    if (RAW_RUNTIME_ROUTES_WITHOUT_OPENAPI.has(entry)) continue
    routes.add(entry)
  }
  return routes
}

function openapiRoutes(spec: OpenApiSpec) {
  const routes = new Set<string>()
  for (const [routePath, operations] of Object.entries(spec.paths ?? {})) {
    for (const method of Object.keys(operations)) {
      if (!OPENAPI_METHODS.has(method)) continue
      routes.add(`${method.toUpperCase()} ${routePath}`)
    }
  }
  return routes
}

function sdkRoutes() {
  const text = fs.readFileSync(SDK_TS, "utf8")
  return extractSdkRoutesFromText(text)
}

function difference(left: Set<string>, right: Set<string>) {
  return [...left].filter((entry) => !right.has(entry)).sort()
}

function readJsonFile(pathname: string) {
  const text = fs.readFileSync(pathname, "utf8").replace(/^\uFEFF/, "")
  return JSON.parse(text) as unknown
}

function minimalDiff(label: string, expected: string, actual: string): string {
  const expectedLines = expected.split("\n")
  const actualLines = actual.split("\n")
  const max = Math.max(expectedLines.length, actualLines.length)
  const out: string[] = [`--- ${label} (tracked)`, `+++ ${label} (generated)`]
  let shown = 0
  for (let i = 0; i < max && shown < 40; i++) {
    if (expectedLines[i] !== actualLines[i]) {
      if (expectedLines[i] !== undefined) out.push(`-${i + 1}: ${expectedLines[i]}`)
      if (actualLines[i] !== undefined) out.push(`+${i + 1}: ${actualLines[i]}`)
      shown++
    }
  }
  if (shown >= 40) out.push("... (truncated, more diffs follow)")
  return out.join("\n")
}

export function compareOpenApiSpecs(
  generated: unknown,
  tracked: unknown,
  serializeOpenApiSpec: (value: unknown) => string,
): InventoryViolation[] {
  const generatedText = serializeOpenApiSpec(generated)
  const trackedText = serializeOpenApiSpec(tracked)
  if (generatedText === trackedText) return []
  return [
    {
      rule: "generated-openapi-differs-tracked-openapi",
      entries: [minimalDiff(path.relative(ROOT, SDK_OPENAPI).replace(/\\/g, "/"), trackedText, generatedText)],
    },
  ]
}

export function missingSuccessModels(spec: OpenApiSpec) {
  const entries: string[] = []
  for (const [url, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, value] of Object.entries(item)) {
      if (!OPENAPI_METHODS.has(method)) continue
      const operation = value as {
        responses?: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }>
      }
      const success = operation.responses?.["200"]
      if (!success) continue
      const media = Object.entries(success.content ?? {})
      const route = `${method.toUpperCase()} ${url}`
      if (!media.length) entries.push(route)
      for (const [type, { schema }] of media) {
        if (!schema || !["$ref", "type", "oneOf", "anyOf", "allOf", "enum", "const"].some((key) => Object.hasOwn(schema, key))) {
          entries.push(`${route} (${type})`)
        }
      }
    }
  }
  return entries.sort()
}

export function collectInventoryViolations(input: {
  runtime: Set<string>
  generated: OpenApiSpec
  tracked: OpenApiSpec
  sdk: Set<string>
  serializeOpenApiSpec: (value: unknown) => string
}): InventoryViolation[] {
  const generatedOpenapi = openapiRoutes(input.generated)
  const trackedOpenapi = openapiRoutes(input.tracked)

  return [
    {
      rule: "missing-200-response-model",
      entries: missingSuccessModels(input.generated),
    },
    {
      rule: "runtime-route-missing-openapi",
      entries: difference(input.runtime, generatedOpenapi),
    },
    {
      rule: "openapi-route-missing-runtime",
      entries: difference(generatedOpenapi, input.runtime),
    },
    {
      rule: "generated-openapi-missing-tracked-openapi",
      entries: difference(generatedOpenapi, trackedOpenapi),
    },
    {
      rule: "tracked-openapi-missing-generated-openapi",
      entries: difference(trackedOpenapi, generatedOpenapi),
    },
    {
      rule: "openapi-route-missing-sdk",
      entries: difference(trackedOpenapi, input.sdk),
    },
    {
      rule: "sdk-route-missing-openapi",
      entries: difference(input.sdk, trackedOpenapi),
    },
    ...compareOpenApiSpecs(input.generated, input.tracked, input.serializeOpenApiSpec),
  ].filter((violation) => violation.entries.length > 0)
}

export function streamViolations(spec: OpenApiSpec, handlers: Set<string>, sdk: Set<string>): InventoryViolation[] {
  const operations = new Set<string>()
  const routes = new Set<string>()
  for (const [url, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const [method, value] of Object.entries(pathItem)) {
      if (!OPENAPI_METHODS.has(method)) continue
      const operation = value as {
        operationId: string
        responses?: Record<string, { content?: Record<string, unknown> }>
      }
      if (!operation.responses?.["200"]?.content?.["text/event-stream"]) continue
      operations.add(`${method.toUpperCase()} ${operation.operationId}`)
      routes.add(`${method.toUpperCase()} ${url}`)
    }
  }
  return [
    { rule: "stream-handler-missing-event-media", entries: difference(handlers, operations) },
    { rule: "event-media-missing-stream-handler", entries: difference(operations, handlers) },
    { rule: "event-media-missing-sdk-stream", entries: difference(routes, sdk) },
    { rule: "sdk-stream-missing-event-media", entries: difference(sdk, routes) },
  ].filter((violation) => violation.entries.length)
}

async function scanInventory(handlers: Set<string>): Promise<InventoryViolation[]> {
  const { generateOpenApiSpec, serializeOpenApiSpec } = await import("../../src/cli/cmd/generate")
  const generated = await generateOpenApiSpec()
  const tracked = readJsonFile(SDK_OPENAPI) as OpenApiSpec
  const runtime = await runtimeRoutes()
  const generatedSdk = sdkRoutes()

  return [
    ...collectInventoryViolations({ runtime, generated, tracked, sdk: generatedSdk.routes, serializeOpenApiSpec }),
    ...streamViolations(generated, handlers, generatedSdk.streams),
  ]
}

async function main() {
  const files = routeFiles()
  const { violations, streams } = scan(files)
  const inventoryViolations = await scanInventory(streams)
  if (violations.length === 0 && inventoryViolations.length === 0) {
    console.log(
      `api:routes-check ok — ${Object.keys(RULES).length} rules and route inventory clean across ${files.length} files, ${streams.size} streams`,
    )
    return
  }

  if (violations.length > 0) {
    console.error(`api:routes-check found ${violations.length} static violation(s):\n`)
    for (const v of violations) {
      const rel = path.relative(ROOT, v.file).replace(/\\/g, "/")
      console.error(`  ${rel}:${v.line}  [${v.rule}]`)
      console.error(`    ${v.text}`)
    }
    console.error("")
    console.error("Rules:")
    for (const [rule, description] of Object.entries(RULES)) {
      console.error(`  - ${rule}: ${description}`)
    }
  }

  if (inventoryViolations.length > 0) {
    console.error(`api:routes-check found ${inventoryViolations.length} route inventory violation(s):\n`)
    for (const violation of inventoryViolations) {
      console.error(`  [${violation.rule}]`)
      for (const entry of violation.entries) console.error(`    ${entry}`)
    }
  }
  process.exitCode = 1
}

async function runCheck(args: string[]) {
  if (args.length) {
    if (args.length !== 2 || args[0] !== "--treeish") throw new Error("Usage: routes.ts [--treeish <commit>]")
    const { withSourceSnapshot } = await import("./module-topology")
    return withSourceSnapshot(args, async ({ root, label }) => {
      // The generator, runtime, SDK and checker must all come from this commit.
      console.log(`api:routes-check (${label})`)
      const child = Bun.spawn([process.execPath, "run", "packages/opencorvus/script/check/routes.ts"], {
        cwd: root,
        stdout: "inherit",
        stderr: "inherit",
      })
      const code = await child.exited
      if (code !== 0) throw new Error(`api:routes-check failed (${label}, exit ${code})`)
    })
  }
  const runtime = await bootstrapIsolatedTestRuntime("runner")
  try {
    Object.assign(process.env, isolatedTestChildEnvironment(runtime))
    await main()
  } finally {
    await removeIsolatedTestRuntime(runtime)
  }
}

if (import.meta.main) await runCheck(process.argv.slice(2))
