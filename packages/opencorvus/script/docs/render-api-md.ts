#!/usr/bin/env bun
import path from "node:path"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import {
  bootstrapIsolatedTestRuntime,
  isolatedTestChildEnvironment,
  removeIsolatedTestRuntime,
} from "@opencorvus-ai/util/test-runtime-environment"

type ChineseReference = typeof import("./api-zh").chineseReference

type GroupCfg = {
  title_en: string
  title_zh: string
  order: number
  merge_into?: string
}

type I18n = {
  title_en: string
  title_zh: string
  auth_en_lead: string
  auth_zh_lead: string
  directory_scope_en_heading: string
  directory_scope_zh_heading: string
  directory_scope_en_lead: string
  directory_scope_zh_lead: string
  generated_lead_en: string
  generated_lead_zh: string
  section_endpoints_en: string
  section_endpoints_zh: string
  method_en: string
  method_zh: string
  path_en: string
  path_zh: string
  summary_en: string
  summary_zh: string
  opid_en: string
  opid_zh: string
  no_summary_en: string
  no_summary_zh: string
  groups: Record<string, GroupCfg>
}

type Op = {
  method: string
  path: string
  operationId: string
  summary?: string
  requestBodyFields: string[]
  requiredQueryFields: string[]
  errorNames: string[]
}

type Group = {
  key: string
  title_en: string
  title_zh: string
  order: number
  ops: Op[]
}

const HTTP_METHODS = ["get", "post", "put", "delete", "patch"] as const

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const I18N_PATH = path.join(import.meta.dir, "i18n.json")
const OUT_EN = path.join(REPO_ROOT, "packages", "web", "src", "content", "docs", "reference", "api.mdx")
const OUT_ZH = path.join(REPO_ROOT, "packages", "web", "src", "content", "docs", "zh-cn", "reference", "api.mdx")

function readInput(filePath: string, treeish?: string) {
  if (!treeish) return fs.readFileSync(filePath, "utf8")
  const relative = path.relative(REPO_ROOT, filePath).split(path.sep).join("/")
  return execFileSync("git", ["show", `${treeish}:${relative}`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
}

function loadJson<T>(p: string, treeish?: string): T {
  return JSON.parse(readInput(p, treeish).replace(/^\uFEFF/, "")) as T
}

function firstSegment(p: string): string {
  const trimmed = p.replace(/^\//, "")
  const seg = trimmed.split("/")[0] ?? "misc"
  return seg.toLowerCase()
}

type DocumentSpec = Awaited<ReturnType<typeof import("../../src/cli/cmd/generate").generateOpenApiSpec>>
type Operation = NonNullable<NonNullable<DocumentSpec["paths"]>[string]["get"]>
function requestBodyFields(op: Operation, schemas: Record<string, unknown>): string[] {
  const body = op.requestBody
  const schema = body && "content" in body ? body.content?.["application/json"]?.schema : undefined
  if (!schema || typeof schema !== "object") return []
  return Array.from(requestSchemaPropertyNames(schema, schemas)).sort()
}

export function requestSchemaPropertyNames(
  schema: unknown,
  schemas: Record<string, unknown>,
  out = new Set<string>(),
  visited = new Set<string>(),
): Set<string> {
  if (!schema || typeof schema !== "object") return out
  const node = schema as Record<string, unknown>
  const ref = node.$ref
  const prefix = "#/components/schemas/"
  if (typeof ref === "string" && ref.startsWith(prefix) && !visited.has(ref)) {
    visited.add(ref)
    const name = ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~")
    if (Object.hasOwn(schemas, name)) requestSchemaPropertyNames(schemas[name], schemas, out, visited)
  }
  if (node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)) {
    for (const name of Object.keys(node.properties)) out.add(name)
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    const branches = node[key]
    if (!Array.isArray(branches)) continue
    for (const branch of branches) requestSchemaPropertyNames(branch, schemas, out, visited)
  }
  return out
}

function schemaRefName(ref: string): string {
  return ref.split("/").at(-1) ?? ref
}

function namedErrorNamesFromSchema(schema: unknown, out = new Set<string>()): Set<string> {
  if (!schema || typeof schema !== "object") return out
  const node = schema as {
    $ref?: string
    properties?: { name?: { const?: unknown } }
    anyOf?: unknown[]
    oneOf?: unknown[]
    allOf?: unknown[]
  }
  if (typeof node.$ref === "string") out.add(schemaRefName(node.$ref))
  const nameConst = node.properties?.name?.const
  if (typeof nameConst === "string") out.add(nameConst)
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(node[key])) {
      for (const child of node[key]) namedErrorNamesFromSchema(child, out)
    }
  }
  return out
}

function responseErrorNames(op: Operation): string[] {
  const names = new Set<string>()
  for (const [status, response] of Object.entries(op?.responses ?? {})) {
    if (!/^[45]\d\d$/.test(status)) continue
    const schema = response && "content" in response ? response.content?.["application/json"]?.schema : undefined
    namedErrorNamesFromSchema(schema, names)
  }
  return Array.from(names).sort()
}

function collectOps(spec: DocumentSpec): Op[] {
  const out: Op[] = []
  for (const [pth, item] of Object.entries(spec.paths ?? {})) {
    for (const m of HTTP_METHODS) {
      const op = item?.[m]
      if (!op || typeof op !== "object") continue
      if (!op.operationId) throw new Error(`OpenAPI operation ${m.toUpperCase()} ${pth} is missing operationId`)
      out.push({
        method: m.toUpperCase(),
        path: pth,
        operationId: op.operationId,
        summary: typeof op.summary === "string" ? op.summary : undefined,
        requestBodyFields: requestBodyFields(op, spec.components?.schemas ?? {}),
        requiredQueryFields: (op.parameters ?? []).flatMap((param) =>
          "in" in param && param.in === "query" && param.required ? [param.name] : [],
        ),
        errorNames: responseErrorNames(op),
      })
    }
  }
  return out
}

function groupOps(ops: Op[], i18n: I18n): Group[] {
  const map = new Map<string, Group>()
  const cfgs = i18n.groups
  for (const op of ops) {
    const seg = firstSegment(op.path)
    let cfg = cfgs[seg]
    let key = seg
    if (!cfg) {
      throw new Error(`API docs i18n missing route group for first path segment "${seg}" from ${op.method} ${op.path}`)
    }
    if (cfg?.merge_into) {
      key = cfg.merge_into
      cfg = cfgs[key]
      if (!cfg) {
        throw new Error(`API docs i18n group "${seg}" merges into missing group "${key}"`)
      }
    }
    if (typeof cfg.order !== "number") {
      throw new Error(`API docs i18n group "${key}" is missing numeric order`)
    }
    let group = map.get(key)
    if (!group) {
      group = {
        key,
        title_en: cfg.title_en,
        title_zh: cfg.title_zh,
        order: cfg.order,
        ops: [],
      }
      map.set(key, group)
    }
    group.ops.push(op)
  }
  for (const g of map.values()) {
    g.ops.sort((a, b) => {
      if (a.path !== b.path) return a.path < b.path ? -1 : 1
      return a.method < b.method ? -1 : 1
    })
  }
  return Array.from(map.values()).sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return a.title_en < b.title_en ? -1 : 1
  })
}

function chineseSummary(group: Group, op: Op, chineseReference: ChineseReference) {
  const summary = chineseReference[group.key]?.summaries[op.operationId]
  if (!summary) throw new Error(`Missing Chinese API summary for ${group.key}/${op.operationId}`)
  return summary
}

type Lang = "en" | "zh"

function render(groups: Group[], i18n: I18n, lang: Lang, chineseReference: ChineseReference): string {
  const isZh = lang === "zh"
  const title = isZh ? i18n.title_zh : i18n.title_en
  const description = isZh
    ? "HTTP API 参考--由生成的 OpenAPI 规格自动生成。"
    : "HTTP API reference--auto-generated from the generated OpenAPI spec."
  const generated = isZh ? i18n.generated_lead_zh : i18n.generated_lead_en
  const auth = isZh ? i18n.auth_zh_lead : i18n.auth_en_lead
  const directoryScopeHeading = isZh ? i18n.directory_scope_zh_heading : i18n.directory_scope_en_heading
  const directoryScopeLead = isZh ? i18n.directory_scope_zh_lead : i18n.directory_scope_en_lead
  const sec = isZh ? i18n.section_endpoints_zh : i18n.section_endpoints_en
  const m = isZh ? "方法" : i18n.method_en
  const p = isZh ? i18n.path_zh : i18n.path_en
  const sum = isZh ? i18n.summary_zh : i18n.summary_en
  const oid = isZh ? i18n.opid_zh : i18n.opid_en
  const noSummary = isZh ? i18n.no_summary_zh : i18n.no_summary_en

  const lines: string[] = []
  lines.push("---")
  lines.push(`title: ${title}`)
  lines.push(`description: ${JSON.stringify(description)}`)
  lines.push("---")
  lines.push("")
  lines.push(`> ${generated}`)
  lines.push("")
  lines.push(isZh ? "## 认证" : "## Authentication")
  lines.push("")
  lines.push(auth)
  lines.push("")
  lines.push(`## ${directoryScopeHeading}`)
  lines.push("")
  lines.push(directoryScopeLead)
  lines.push("")
  lines.push(`## ${sec}`)
  lines.push("")
  for (const g of groups) {
    const groupTitle = isZh ? chineseReference[g.key]!.title : g.title_en
    lines.push(`### ${groupTitle}`)
    lines.push("")
    lines.push(`| ${m} | ${p} | ${sum} | ${oid} |`)
    lines.push(`|---|---|---|---|`)
    for (const op of g.ops) {
      const summary = isZh ? chineseSummary(g, op, chineseReference) : (op.summary ?? "").trim() || noSummary
      lines.push(
        `| ${op.method} | \`${op.path}\` | ${escapeCell(withContract(summary, op, isZh))} | \`${op.operationId}\` |`,
      )
    }
    lines.push("")
  }
  return lines.join("\n").replace(/\n+$/g, "") + "\n"
}

function withContract(summary: string, op: Op, isZh: boolean): string {
  const details: string[] = []
  if (op.requiredQueryFields.length) {
    const label = isZh ? "必填查询参数" : "Required query parameters"
    details.push(`${label} ${op.requiredQueryFields.map((name) => `\`${name}\``).join(", ")}`)
  }
  if (op.requestBodyFields.length > 0) {
    const label = isZh ? "请求体" : "Body"
    details.push(`${label}: ${op.requestBodyFields.map((name) => `\`${name}\``).join(", ")}`)
  }
  if (op.errorNames.length > 0) {
    const label = isZh ? "错误" : "Errors"
    details.push(`${label}: ${op.errorNames.map((name) => `\`${name}\``).join(", ")}`)
  }
  return details.length > 0 ? `${summary} ${details.join("; ")}.` : summary
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

export function writeOrCheck(
  filePath: string,
  content: string,
  mode: "write" | "check",
  treeish?: string,
): { ok: boolean; diff?: string } {
  if (mode === "write") {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) return { ok: true }
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content, "utf8")
    return { ok: true }
  }
  let onDisk = ""
  try {
    onDisk = readInput(filePath, treeish)
  } catch {
    return { ok: false, diff: `${filePath} does not exist` }
  }
  if (onDisk === content) return { ok: true }
  return {
    ok: false,
    diff: minimalDiff(treeish ? `${treeish}:${path.relative(REPO_ROOT, filePath)}` : filePath, onDisk, content),
  }
}

function minimalDiff(label: string, a: string, b: string): string {
  const aLines = a.split("\n")
  const bLines = b.split("\n")
  const max = Math.max(aLines.length, bLines.length)
  const out: string[] = [`--- ${label} (on disk)`, `+++ ${label} (regenerated)`]
  let shown = 0
  for (let i = 0; i < max && shown < 40; i++) {
    if (aLines[i] !== bLines[i]) {
      if (aLines[i] !== undefined) out.push(`-${i + 1}: ${aLines[i]}`)
      if (bLines[i] !== undefined) out.push(`+${i + 1}: ${bLines[i]}`)
      shown++
    }
  }
  if (shown >= 40) out.push("... (truncated, more diffs follow)")
  return out.join("\n")
}

function loadChineseReference(treeish?: string): ChineseReference {
  if (!treeish) return (require("./api-zh") as typeof import("./api-zh")).chineseReference
  const source = readInput(path.join(import.meta.dir, "api-zh.ts"), treeish)
  // The translation module computes its summaries. Evaluate the selected
  // revision in a child, without importing the working-tree translation module.
  const output = execFileSync(process.execPath, ["run", "-"], {
    input: source + "\nconsole.log(JSON.stringify(chineseReference))",
    encoding: "utf8",
    windowsHide: true,
    cwd: REPO_ROOT,
  })
  return JSON.parse(output)
}

export function renderApiReferences(spec: DocumentSpec, treeish?: string) {
  const reference = loadChineseReference(treeish)
  const i18n = loadJson<I18n>(I18N_PATH, treeish)
  const ops = collectOps(spec)
  const groups = groupOps(ops, i18n)
  const en = render(groups, i18n, "en", reference)
  const zh = render(groups, i18n, "zh", reference)
  return { en, zh, ops, groups }
}

async function main(treeish?: string) {
  const mode = process.argv.includes("--check") ? "check" : "write"
  const spec = treeish
    ? loadJson<DocumentSpec>(path.join(REPO_ROOT, "packages/sdk/openapi.json"), treeish)
    : await (await import("../../src/cli/cmd/generate")).generateOpenApiSpec()
  const { en, zh, ops, groups } = renderApiReferences(spec, treeish)
  const enRes = writeOrCheck(OUT_EN, en, mode, treeish)
  const zhRes = writeOrCheck(OUT_ZH, zh, mode, treeish)
  if (mode === "write") {
    console.log(
      `wrote: ${path.relative(REPO_ROOT, OUT_EN)} (${en.length} bytes, ${ops.length} ops, ${groups.length} groups)`,
    )
    console.log(`wrote: ${path.relative(REPO_ROOT, OUT_ZH)} (${zh.length} bytes)`)
    return
  }
  if (!enRes.ok || !zhRes.ok) {
    if (enRes.diff) console.error(enRes.diff)
    if (zhRes.diff) console.error(zhRes.diff)
    console.error(`docs:check failed: regenerated output differs from ${treeish ?? "on-disk"} markdown`)
    process.exitCode = 1
    return
  }
  console.log(`docs:check ok (${ops.length} ops, ${groups.length} groups)`)
}

if (import.meta.main) {
  const index = process.argv.indexOf("--treeish")
  if (index >= 0) {
    const rev = process.argv[index + 1]
    if (!process.argv.includes("--check") || !rev?.trim() || rev.startsWith("-"))
      throw new Error("Usage: render-api-md.ts --check --treeish <rev>")
    const commit = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`], {
      cwd: REPO_ROOT, encoding: "utf8", windowsHide: true,
    }).trim()
    await main(commit)
  } else {
    const runtime = await bootstrapIsolatedTestRuntime("runner")
    try {
      Object.assign(process.env, isolatedTestChildEnvironment(runtime))
      await main()
    } finally {
      await removeIsolatedTestRuntime(runtime)
    }
  }
}
