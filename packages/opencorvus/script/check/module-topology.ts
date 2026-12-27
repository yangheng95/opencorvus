#!/usr/bin/env bun
import { execFileSync, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"

const repositoryRoot = path.resolve(import.meta.dir, "..", "..", "..", "..")
const sourcePrefix = "packages/opencorvus/src/"
const cleanImportEntrypoints = [
  "packages/opencorvus/src/project/implicit-project.ts",
  "packages/opencorvus/src/browser-use/extension.ts",
  "packages/opencorvus/src/computer-use/extension.ts",
  "packages/opencorvus/src/vision-toolkit/extension.ts",
  "packages/opencorvus/src/runtime/agent-loop.ts",
  "packages/opencorvus/src/runtime/subagent-runtime.ts",
  "packages/opencorvus/src/runtime/extension-host.ts",
  "packages/opencorvus/src/runtime/tool-pipeline.ts",
  "packages/opencorvus/src/runtime/harness-protocol.ts",
  "packages/opencorvus/src/session/loop.ts",
  "packages/opencorvus/src/config/config.ts",
] as const
const forbiddenDependencyRules: ReadonlyArray<{
  source: string
  forbiddenTargetPrefixes: readonly string[]
  reason: string
}> = [
  {
    source: "packages/opencorvus/src/runtime/agent-loop.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
      "packages/opencorvus/src/tool/surface-resolver.ts",
    ],
    reason: "AgentLoop microkernel must remain business-domain agnostic",
  },
  {
    source: "packages/opencorvus/src/runtime/turn-budget.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
      "packages/opencorvus/src/tool/surface-resolver.ts",
    ],
    reason: "AgentLoop turn-budget primitives must remain business-domain agnostic",
  },
  {
    source: "packages/opencorvus/src/runtime/subagent-runtime.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
    ],
    reason: "SubagentRuntime primitives must remain business-domain agnostic and acyclic",
  },
  {
    source: "packages/opencorvus/src/runtime/extension-host.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
    ],
    reason: "ExtensionHost container and Runtime Profiles must remain business-domain agnostic and acyclic",
  },
  {
    source: "packages/opencorvus/src/runtime/tool-pipeline.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
    ],
    reason: "ToolPipeline Stream-then-Execute primitives must remain business-domain agnostic and acyclic",
  },
  {
    source: "packages/opencorvus/src/runtime/harness-protocol.ts",
    forbiddenTargetPrefixes: [
      "packages/opencorvus/src/orchestrator/",
      "packages/opencorvus/src/engine/",
      "packages/opencorvus/src/mission/",
      "packages/opencorvus/src/expert-squad/",
      "packages/opencorvus/src/scheduler/",
      "packages/opencorvus/src/protocol/",
      "packages/opencorvus/src/agent/",
      "packages/opencorvus/src/session/",
    ],
    reason: "HarnessProtocol Op/Event primitives must remain pure, transport-agnostic, and business-domain agnostic",
  },
]
const cleanImportTimeoutMs = 120_000
const snapshotMaterializationPaths = [
  // Workspace links under packages/opencorvus/node_modules are relative to
  // packages/*. A clean snapshot therefore needs the exact treeish versions
  // of those packages too; otherwise Bun resolves (for example)
  // @opencorvus-ai/util into an absent snapshot/packages/util directory and
  // reports a false clean-import failure against a valid commit.
  "packages",
  "expert-squads",
] as const

type Graph = Map<string, ReadonlySet<string>>
type SnapshotRequest = {
  prePush?: boolean
  treeish: string
  label: string
}
type MaterializedSnapshot = {
  root: string
  label: string
  productionModules: string[]
}

function gitOutput(args: readonly string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repositoryRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`)
  }
  return result.stdout.toString()
}

function productionModulesFromListing(listed: string): string[] {
  return listed
    .split(/\r?\n/)
    .filter(
      (file) =>
        /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/\.d\.[cm]?ts$/.test(file) && !file.includes("/skill/builtin/"),
    )
    .sort()
}

async function linkSnapshotDependencies(snapshotRoot: string): Promise<void> {
  const workspaceRoots = (await readdir(path.join(repositoryRoot, "packages"), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}`)
  workspaceRoots.push("packages/sdk/js")

  const dependencyRoots = new Set(["node_modules", ...workspaceRoots.map((root) => `${root}/node_modules`)])
  for (const relative of dependencyRoots) {
    const source = path.join(repositoryRoot, relative)
    const target = path.join(snapshotRoot, relative)
    const sourceIsDirectory = await stat(source).then(
      (value) => value.isDirectory(),
      () => false,
    )
    if (!sourceIsDirectory) continue
    await mkdir(path.dirname(target), { recursive: true })
    await symlink(source, target, process.platform === "win32" ? "junction" : "dir")
  }
}

function buildSnapshotRuntimeDependencies(snapshotRoot: string): void {
  const result = Bun.spawnSync(
    [
      process.execPath,
      path.join(repositoryRoot, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      "packages/sdk/js/tsconfig.json",
    ],
    {
      cwd: snapshotRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  if (result.exitCode !== 0) {
    throw new Error(`snapshot SDK build failed: ${result.stderr.toString().trim() || result.stdout.toString().trim()}`)
  }
}

function snapshotRequest(args: readonly string[]): SnapshotRequest {
  if (args.length === 0) {
    const commit = gitOutput(["rev-parse", "--verify", "HEAD^{commit}"]).trim()
    return { treeish: commit, label: `head:${commit.slice(0, 12)}` }
  }
  if (args.length === 1 && args[0] === "--index") {
    const tree = gitOutput(["write-tree"]).trim()
    return { treeish: tree, label: `index:${tree.slice(0, 12)}` }
  }
  if (args.length === 2 && (args[0] === "--treeish" || args[0] === "--pre-push")) {
    const commit = gitOutput(["rev-parse", "--verify", `${args[1]}^{commit}`]).trim()
    return { treeish: commit, label: `treeish:${commit.slice(0, 12)}`, prePush: args[0] === "--pre-push" }
  }
  throw new Error("Usage: module-topology.ts [--index | --treeish <commit-ish> | --pre-push <commit-ish>]")
}

const cleanupRetryableCodes = new Set(["EBUSY", "EPERM", "ENOTEMPTY"])

export async function removeTemporaryPath(
  target: string,
  options?: {
    remove?: (target: string) => Promise<void>
    attempts?: number
    delayMs?: number
  },
): Promise<void> {
  const remove = options?.remove ?? ((value: string) => rm(value, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const attempts = options?.attempts ?? 6
  const delayMs = options?.delayMs ?? 150
  for (let attempt = 1; ; attempt += 1) {
    try {
      await remove(target)
      return
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
      if (!cleanupRetryableCodes.has(code) || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
    }
  }
}

async function materializeSnapshot(request: SnapshotRequest): Promise<MaterializedSnapshot> {
  const snapshotRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-module-topology-snapshot-"))
  try {
    const productionModules = productionModulesFromListing(
      gitOutput(["ls-tree", "-r", "--name-only", request.treeish, "--", sourcePrefix]),
    )
    const archivePath = path.join(snapshotRoot, "snapshot.tar")
    const archive = Bun.spawnSync(
      [
        "git",
        "archive",
        "--format=tar",
        `--output=${archivePath}`,
        request.treeish,
        // The hook also needs root scripts, manifests, docs and their transitive inputs.
        ...(request.prePush ? [] : ["--", ...snapshotMaterializationPaths]),
      ],
      { cwd: repositoryRoot, stdout: "pipe", stderr: "pipe" },
    )
    if (archive.exitCode !== 0) {
      throw new Error(`git archive failed: ${archive.stderr.toString().trim()}`)
    }
    extractSnapshotArchive(snapshotRoot, path.basename(archivePath))
    await removeTemporaryPath(archivePath)
    if (request.prePush) await checkSnapshotBunVersion(snapshotRoot)
    await linkSnapshotDependencies(snapshotRoot)
    buildSnapshotRuntimeDependencies(snapshotRoot)
    return { root: snapshotRoot, label: request.label, productionModules }
  } catch (error) {
    await removeTemporaryPath(snapshotRoot)
    throw error
  }
}

export function extractSnapshotArchive(snapshotRoot: string, archiveName: string): void {
  if (path.basename(archiveName) !== archiveName) {
    throw new Error(`snapshot archive must be addressed by basename: ${archiveName}`)
  }
  const extract = spawnSync("tar", ["-xf", archiveName, "-C", "."], {
    cwd: snapshotRoot,
    encoding: "utf8",
    windowsHide: true,
  })
  if (extract.error) throw extract.error
  if (extract.status !== 0) {
    throw new Error(`tar extraction failed: ${extract.stderr.trim()}`)
  }
}

function runtimeModuleSpecifier(statement: ts.Statement): string | undefined {
  if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    const clause = statement.importClause
    if (!clause) return statement.moduleSpecifier.text
    if (clause.isTypeOnly) return undefined
    if (clause.name) return statement.moduleSpecifier.text
    const bindings = clause.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) return statement.moduleSpecifier.text
    if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((element) => !element.isTypeOnly)) {
      return statement.moduleSpecifier.text
    }
    return undefined
  }
  if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
    if (statement.isTypeOnly) return undefined
    const clause = statement.exportClause
    if (!clause || ts.isNamespaceExport(clause)) return statement.moduleSpecifier.text
    if (ts.isNamedExports(clause) && clause.elements.some((element) => !element.isTypeOnly)) {
      return statement.moduleSpecifier.text
    }
  }
  return undefined
}

function resolveProductionModule(from: string, specifier: string, modules: ReadonlySet<string>): string | undefined {
  let unresolved: string
  if (specifier.startsWith("@/")) {
    unresolved = `${sourcePrefix}${specifier.slice(2)}`
  } else if (specifier.startsWith(".")) {
    unresolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
  } else {
    return undefined
  }

  const bases = [unresolved]
  if (/\.(?:c|m)?jsx?$/.test(unresolved)) bases.push(unresolved.replace(/\.(?:c|m)?jsx?$/, ""))
  for (const base of bases) {
    if (modules.has(base)) return base
    for (const stem of [base, base + "/index"]) {
      for (const extension of [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]) {
        const candidate = stem + extension
        if (modules.has(candidate)) return candidate
      }
    }
  }
  return undefined
}

function anyModuleSpecifier(statement: ts.Statement): string | undefined {
  if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    return statement.moduleSpecifier.text
  }
  if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
    return statement.moduleSpecifier.text
  }
  return undefined
}

async function checkForbiddenDependencies(
  snapshotRoot: string,
  files: readonly string[],
): Promise<string[]> {
  const modules = new Set(files)
  const failures: string[] = []
  for (const rule of forbiddenDependencyRules) {
    if (!modules.has(rule.source)) continue
    const source = await readFile(path.join(snapshotRoot, rule.source), "utf8")
    const sourceFile = ts.createSourceFile(
      rule.source,
      source,
      ts.ScriptTarget.Latest,
      true,
      rule.source.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    )
    for (const statement of sourceFile.statements) {
      const specifier = anyModuleSpecifier(statement)
      if (!specifier) continue
      const target = resolveProductionModule(rule.source, specifier, modules)
      if (!target) continue
      if (rule.forbiddenTargetPrefixes.some((prefix) => target.startsWith(prefix))) {
        failures.push(`forbidden dependency ${rule.source} -> ${target} (${rule.reason})`)
      }
    }
  }
  return failures
}

export async function runtimeGraph(
  snapshotRoot: string,
  files: readonly string[],
): Promise<{ graph: Graph; literalImports: Graph; withLazyImports: Graph; edgeCount: number }> {
  const modules = new Set(files)
  const graph = new Map<string, Set<string>>(files.map((file) => [file, new Set()]))
  const literalImports = new Map<string, Set<string>>()
  const withLazyImports = new Map<string, Set<string>>()
  for (const file of files) {
    const source = await readFile(path.join(snapshotRoot, file), "utf8")
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    for (const statement of sourceFile.statements) {
      const specifier = runtimeModuleSpecifier(statement)
      if (!specifier) continue
      const target = resolveProductionModule(file, specifier, modules)
      if (target) graph.get(file)!.add(target)
    }
    const dynamic = new Set<string>()
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      ) {
        let argument = node.arguments[0]
        while (
          argument &&
          (ts.isAsExpression(argument) ||
            ts.isTypeAssertionExpression(argument) ||
            ts.isParenthesizedExpression(argument) ||
            ts.isNonNullExpression(argument) ||
            ts.isSatisfiesExpression(argument))
        ) {
          argument = argument.expression
        }
        if (argument && ts.isStringLiteralLike(argument)) {
          const target = resolveProductionModule(file, argument.text, modules)
          if (target) dynamic.add(target)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
    literalImports.set(file, dynamic)
    withLazyImports.set(file, new Set([...graph.get(file)!, ...dynamic]))
  }
  return {
    graph,
    literalImports,
    withLazyImports,
    edgeCount: [...graph.values()].reduce((total, targets) => total + targets.size, 0),
  }
}

export function stronglyConnectedComponents(graph: Graph): string[][] {
  let nextIndex = 0
  const indices = new Map<string, number>()
  const lowLinks = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const components: string[][] = []

  const visit = (node: string) => {
    indices.set(node, nextIndex)
    lowLinks.set(node, nextIndex)
    nextIndex += 1
    stack.push(node)
    onStack.add(node)

    for (const target of graph.get(node) ?? []) {
      if (!indices.has(target)) {
        visit(target)
        lowLinks.set(node, Math.min(lowLinks.get(node)!, lowLinks.get(target)!))
      } else if (onStack.has(target)) {
        lowLinks.set(node, Math.min(lowLinks.get(node)!, indices.get(target)!))
      }
    }

    if (lowLinks.get(node) !== indices.get(node)) return
    const component: string[] = []
    let member: string
    do {
      member = stack.pop()!
      onStack.delete(member)
      component.push(member)
    } while (member !== node)
    components.push(component.sort())
  }

  for (const node of graph.keys()) {
    if (!indices.has(node)) visit(node)
  }
  return components
}

export function cyclicComponents(graph: Graph): string[][] {
  return stronglyConnectedComponents(graph)
    .filter((component) => component.length > 1 || graph.get(component[0]!)?.has(component[0]!))
    .sort((a, b) => b.length - a.length)
}

export function literalCycleMetrics(components: readonly string[][]) {
  const counts = new Map<string, number>()
  let largest = 0
  for (const component of components) {
    largest = Math.max(largest, component.length)
    for (const file of component) {
      const [subsystem] = file.slice(sourcePrefix.length).split("/")
      counts.set(subsystem, (counts.get(subsystem) ?? 0) + 1)
    }
  }
  const top = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 10)
  return { count: components.length, largest, top }
}

function componentDiagnostic(component: readonly string[], graph: Graph): string {
  const members = new Set(component)
  const edges = component.flatMap((source) =>
    [...(graph.get(source) ?? [])]
      .filter((target) => members.has(target))
      .sort()
      .map((target) => `    ${source} -> ${target}`),
  )
  return [
    `  component (${component.length})`,
    ...component.map((member) => `    ${member}`),
    "  internal edges",
    ...edges,
  ].join("\n")
}

async function checkCleanImports(snapshotRoot: string): Promise<string[]> {
  const failures: string[] = []
  const runtimeRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-module-topology-"))
  try {
    for (const entrypoint of cleanImportEntrypoints) {
      const url = pathToFileURL(path.join(snapshotRoot, entrypoint)).href
      const result = Bun.spawnSync(
        [process.execPath, "--eval", `await import(${JSON.stringify(url)}); process.exit(0)`],
        {
          cwd: snapshotRoot,
          env: { ...process.env, OPENCORVUS_HOME: runtimeRoot },
          stdout: "pipe",
          stderr: "pipe",
          timeout: cleanImportTimeoutMs,
        },
      )
      if (result.exitCode !== 0) {
        failures.push(
          `clean import failed for ${entrypoint}: ${cleanImportFailureDetail({
            stderr: result.stderr.toString().trim(),
            exitCode: result.exitCode,
            signalCode: result.signalCode,
            exitedDueToTimeout: result.exitedDueToTimeout,
          })}`,
        )
      }
    }
  } finally {
    await removeTemporaryPath(runtimeRoot)
  }
  return failures
}

export function cleanImportFailureDetail(input: {
  stderr: string
  exitCode: number | null
  signalCode: string | null | undefined
  exitedDueToTimeout: boolean | undefined
}): string {
  if (input.stderr) return input.stderr
  if (input.exitedDueToTimeout) {
    return `timed out after ${cleanImportTimeoutMs}ms${input.signalCode ? ` (${input.signalCode})` : ""}`
  }
  if (input.signalCode) return `terminated by signal ${input.signalCode}`
  return `exit ${input.exitCode}`
}

export async function workingTreeModules() {
  const entries = await readdir(path.join(repositoryRoot, sourcePrefix), { recursive: true, encoding: "utf8" })
  const listing = entries.map(entry => sourcePrefix + entry.split(path.sep).join("/")).join("\n")
  return productionModulesFromListing(listing)
}

export async function checkSnapshotBunVersion(root: string) {
  const { packageManager } = await Bun.file(path.join(root, "package.json")).json()
  const expected = typeof packageManager === "string" && packageManager.startsWith("bun@")
    ? packageManager.slice(4)
    : undefined
  if (!expected) throw new Error("Bun version missing from snapshot packageManager")
  if (!Bun.semver.satisfies(process.versions.bun, "^" + expected)) {
    throw new Error(`This script requires bun@^${expected}, but you are using bun@${process.versions.bun}`)
  }
  if (process.versions.bun !== expected) {
    console.warn(`Warning: Bun version ${process.versions.bun} differs from expected ${expected}`)
  }
  return expected
}

export const prePushSnapshotChecks = [
  ["run", "api:routes-check"],
  ["run", "docs:check"],
  ["run", "typecheck"],
  ["run", "check:control-lease-owners"],
  ["run", "check:architecture-index"],
  ["run", "check:package-topology"],
  ["./script/sync-version.ts", "--check"],
  ["./packages/opencorvus/script/generate-website-boundary.ts", "--check"],
  ["./packages/opencorvus/script/check/module-topology.ts", "--working-tree"],
] as const

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === "--working-tree") {
    return checkSnapshot({ root: repositoryRoot, label: "working-tree", productionModules: await workingTreeModules() })
  }
  if (args[0] === "--pre-push") {
    return withSourceSnapshot(args, async ({ root }) => {
      for (const command of prePushSnapshotChecks) {
        execFileSync(process.execPath, command, { cwd: root, stdio: "inherit" })
      }
    })
  }
  await withSourceSnapshot(args, checkSnapshot)
}

export async function withSourceSnapshot(args: readonly string[], check: (snapshot: MaterializedSnapshot) => Promise<void>) {
  const snapshot = await materializeSnapshot(snapshotRequest(args))
  try {
    await check(snapshot)
  } finally {
    await removeTemporaryPath(snapshot.root)
  }
}

export function runtimeCycleReport({ graph, literalImports, withLazyImports }: Awaited<ReturnType<typeof runtimeGraph>>) {
  const staticCycles = cyclicComponents(graph)
  // The deferred project router and its document provider must never pull
  // the server back in, even through intermediate lazy modules.
  const server = sourcePrefix + "server/server.ts"
  const lazyComponents = cyclicComponents(withLazyImports)
  const metrics = literalCycleMetrics(lazyComponents)
  const dynamicOnly = literalCycleMetrics(cyclicComponents(literalImports))
  const serverCycles = lazyComponents.filter((component) => component.includes(server))
  // One failure per combined component, including self-loops. Preserve the
  // narrower diagnostics even when lazy edges join several static cycles.
  const failures = lazyComponents.map((component) => {
    const details = [
      component.includes(server) ? "server import cycle including literal imports" : "combined import cycle",
      componentDiagnostic(component, withLazyImports),
    ]
    for (const cycle of staticCycles) {
      if (component.includes(cycle[0]!)) details.push("static import cycle", componentDiagnostic(cycle, graph))
    }
    return details.join("\n")
  })
  return { metrics, dynamicOnly, serverCycles, staticCycles, failures }
}

async function checkSnapshot(snapshot: MaterializedSnapshot) {
  const files = snapshot.productionModules
  const runtime = await runtimeGraph(snapshot.root, files)
  const { withLazyImports, edgeCount } = runtime
  const { metrics, dynamicOnly, serverCycles, staticCycles, failures } = runtimeCycleReport(runtime)
  const combinedEdges = [...withLazyImports.values()].reduce((total, targets) => total + targets.size, 0)
  console.log(
    `module-topology (${snapshot.label}) full runtime graph including literal dynamic imports — ` +
    `${combinedEdges} edges, cyclic SCC count ${metrics.count}, largest SCC ${metrics.largest} modules, ` +
    `top participating subsystems ${metrics.top.map(([name, count]) => name + "=" + count).join(", ") || "none"}` +
    ` (dynamic-only graph: ${dynamicOnly.count} cyclic components, largest ${dynamicOnly.largest})`,
  )
  failures.push(...(await checkForbiddenDependencies(snapshot.root, files)))
  failures.push(...(await checkCleanImports(snapshot.root)))

  if (failures.length > 0) {
    for (const failure of failures) console.error(`module-topology: ${failure}`)
    console.error(`module-topology FAILED (${failures.length} problem${failures.length === 1 ? "" : "s"})`)
    process.exitCode = 1
    return
  }

  console.log(
    `module-topology ok (${snapshot.label}) — ${files.length} modules, ${edgeCount} static edges, ` +
    `static cycles ${staticCycles.length}; server cycles including literal imports ${serverCycles.length}; ` +
    `${cleanImportEntrypoints.length} clean imports passed`,
  )
}

if (import.meta.main) await main()
