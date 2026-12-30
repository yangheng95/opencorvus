import z from "zod"
import {
  type Node as JsoncNode,
  type ParseError as JsoncParseError,
  applyEdits,
  createScanner,
  findNodeAtLocation,
  modify,
  parseTree,
  parse as parseJsonc,
} from "jsonc-parser"
import { BusEvent } from "@/bus/bus-event"
import { readHookEntries } from "@/hooks/matcher"
import { ConfigPaths } from "./paths"
import { BROWSER_USE_TOOL_IDS } from "@/browser-use/protocol"
import { COMPUTER_USE_TOOL_IDS } from "@/computer-use/protocol"
import {
  Info,
  isRecord,
  InvalidError,
  JsonError,
  type Source,
  PermissionRule,
  type ConfigLoadOptions,
  assertProjectOwnedConfigSource,
  ConversationMcpRef,
} from "./schema"
import { applySecurityPresetOverlay, log, mergeLayerValues } from "./core"
import { conversationAgents, legacyBuiltinKinds, migrateLegacyBuiltinMcp } from "./plugins"

export const Event = {
  ProjectChanged: BusEvent.define("project.config.changed", Info),
}

export function parseEffectiveConfig(value: unknown, source: string): Info {
  const expanded = isRecord(value) ? applySecurityPresetOverlay(value, value) : value
  const parsed = Info.safeParse(expanded)
  if (parsed.success) return parsed.data
  throw new InvalidError({ path: source, issues: parsed.error.issues })
}

function declaredValues(source: unknown, effective: unknown): unknown {
  if (!isRecord(source) || !isRecord(effective)) return structuredClone(effective)
  return Object.fromEntries(
    Object.keys(source)
      .filter((key) => Object.hasOwn(effective, key))
      .map((key) => [key, declaredValues(source[key], effective[key])]),
  )
}

// The old runtime registered both servers by default, even without a project entry.
function migrateBuiltinAssignments(source: Source, base?: Info) {
  for (const agent of conversationAgents) {
    const domain = source.primary_assistant_capabilities?.[agent]?.mcp_servers
    if (!domain) continue
    for (const kind of legacyBuiltinKinds) {
      if (source.mcp?.[kind] || base?.mcp?.[kind]) continue
      if (domain.enabled?.includes(kind)) domain.enabled = domain.enabled.filter((name) => name !== kind)
      if (!domain.disabled?.includes(kind)) continue
      domain.disabled = domain.disabled.filter((name) => name !== kind)
      source.agent ??= {}
      const settings = (source.agent[agent] ??= {})
      if (settings.permission === "deny") continue
      const rules: Record<string, PermissionRule> =
        settings.permission === "allow" ? { "*": "allow" } : (settings.permission ?? {})
      const tools = kind === "browser" ? BROWSER_USE_TOOL_IDS : COMPUTER_USE_TOOL_IDS
      for (const tool of tools) rules[tool] ??= "deny"
      settings.permission = rules
    }
  }
}

export function parseSourceLayer(value: unknown, source: string, base: Info = Info.parse({})): Source {
  // Normalize each declared array as its own value. Extension-list accumulation
  // belongs to the actual layer merge, not the source's writable projection.
  const migratedValue = isRecord(value) ? migrateLegacyBuiltinMcp(value, base) : value
  const effective = parseEffectiveConfig(
    isRecord(migratedValue) ? mergeLayerValues(base as Record<string, unknown>, migratedValue) : migratedValue,
    source,
  )
  return declaredValues(migratedValue, effective) as Source
}

// A candidate must validate its own references. Only existing documents can refer to retired defaults.
export function parseStoredLayer(
  value: unknown,
  source: string,
  base?: Info,
  onInvalidHookEntry?: (source: string, event: string, index?: number) => void,
) {
  if (isRecord(value) && isRecord(value.hooks)) {
    let invalid = false
    const hooks = readHookEntries(value.hooks, (event, index) => {
      invalid = true
      onInvalidHookEntry?.(source, event, index)
      log.warn("invalid declarative hook entry", { source, event, index })
    })
    // Preserve independent valid declarations. A wholly invalid hook source
    // goes through the normal typed Config error instead of becoming empty.
    if (!invalid || Object.values(hooks).some(entries => entries?.length)) value = { ...value, hooks }
  }
  const declared = parseSourceLayer(value, source, base)
  migrateBuiltinAssignments(declared, base)
  return declared
}

export async function load(text: string, options: ConfigPaths.ParseSource, loadOptions?: ConfigLoadOptions) {
  const { source } = await migrateCanonicalConfigText(text, options)
  return loadParsed(source, options, loadOptions)
}

export function loadParsed(data: unknown, origin: ConfigPaths.ParseSource, loadOptions?: ConfigLoadOptions) {
  const source = ConfigPaths.source(origin)

  assertProjectOwnedConfigSource(data, source, loadOptions)
  return parseStoredLayer(data, source, loadOptions?.base, loadOptions?.onInvalidHookEntry)
}

export function patchJsonc(input: string, patch: unknown, path: string[] = [], literalField?: "mcp"): string {
  if (!isRecord(patch) || (path.length === 2 && path[0] === literalField)) {
    // RFC 7396: a null value in the patch signals deletion of that key.
    // jsonc-parser's modify() removes the key when the value is undefined.
    if (patch === null) {
      let current: unknown = parseJsonc(input)
      for (const segment of path) {
        if (!isRecord(current) || !Object.hasOwn(current, segment)) return input
        current = current[segment]
      }
      const tree = parseTree(input, [], { allowTrailingComma: true })
      const targetNode = tree ? findNodeAtLocation(tree, path) : undefined
      const property = targetNode?.parent
      if (property?.type === "property") {
        const scanner = createScanner(input, true)
        const edits = [{ offset: property.offset, length: property.length, content: "" }]
        const removeSeparatorAfter = (item: { offset: number; length: number }) => {
          scanner.setPosition(item.offset + item.length)
          scanner.scan()
          const offset = scanner.getTokenOffset()
          if (input[offset] !== ",") return false
          edits.push({ offset, length: 1, content: "" })
          return true
        }
        const siblings = property.parent?.children ?? []
        const previous = siblings[siblings.indexOf(property) - 1]
        if (!removeSeparatorAfter(property) && previous) removeSeparatorAfter(previous)
        return applyEdits(input, edits)
      }
    }
    const valueToWrite = patch === null ? undefined : patch
    const edits = modify(input, path, valueToWrite, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
      },
    })
    return applyEdits(input, edits)
  }

  let current: unknown = parseJsonc(input)
  for (const segment of path) {
    current = isRecord(current) && Object.hasOwn(current, segment) ? current[segment] : undefined
  }
  if (!isRecord(current)) {
    const hasMaterialValue = (value: unknown): boolean => {
      if (value === null || value === undefined) return false
      if (!isRecord(value)) return true
      const values = Object.values(value)
      if (values.length === 0) return true
      return values.some(hasMaterialValue)
    }
    if (!hasMaterialValue(patch)) return input
    input = applyEdits(input, modify(input, path, {}, { formattingOptions: { insertSpaces: true, tabSize: 2 } }))
  }

  return Object.entries(patch).reduce((result, [key, value]) => {
    if (value === undefined) return result
    return patchJsonc(result, value, [...path, key], literalField)
  }, input)
}

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1
      lineStart = i + 1
    }
  }
  return { line, col: offset - lineStart + 1 }
}

// The JSONC scanner skips entire strings and comments. Only bare references
// need a placeholder, with one code unit for each authored code unit.
function maskBareReferences(text: string) {
  const scanner = createScanner(text)
  const reference = /\{(?:env|file):[^}]+\}/y
  const edits: Parameters<typeof applyEdits>[1] = []
  while (scanner.getPosition() < text.length) {
    scanner.scan()
    const offset = scanner.getTokenOffset()
    if (text[offset] !== "{") continue
    reference.lastIndex = offset
    const token = reference.exec(text)?.[0]
    if (!token) continue
    edits.push({ offset, length: token.length, content: "1".repeat(token.length) })
    scanner.setPosition(offset + token.length)
  }
  return applyEdits(text, edits)
}

/** Reject duplicate decoded object keys in JSONC before projecting or modifying a config file. */
export function assertNoDuplicateJsoncKeys(text: string, configSource: string, maskReferences = false): void {
  checkDuplicateKeys(maskReferences ? maskBareReferences(text) : text, configSource, text)
}

function checkDuplicateKeys(sourceText: string, configSource: string, text: string, original?: JsoncNode) {
  const errors: JsoncParseError[] = []
  const root = parseTree(sourceText, errors, { allowTrailingComma: true })
  if (!root || errors.length > 0) return

  const walk = (node: JsoncNode, path: string[], authored?: JsoncNode) => {
    if (node.type === "object" && node.children) {
      const seen = new Map<string, number>()
      for (const [index, prop] of node.children.entries()) {
        const prior = authored?.type === "object" ? authored.children?.[index] : undefined
        if (prop.type !== "property" || !prop.children || prop.children.length < 2) continue
        const keyNode = prop.children[0]!
        const valueNode = prop.children[1]!
        if (typeof keyNode.value === "string") {
          const offset = prior?.children?.[0]?.offset ?? keyNode.offset
          const firstOffset = seen.get(keyNode.value)
          if (firstOffset !== undefined) {
            const first = offsetToLineCol(text, firstOffset)
            const duplicate = offsetToLineCol(text, offset)
            const fullKey = [...path, keyNode.value].join(".")
            throw new JsonError({
              path: configSource,
              message: `Duplicate key ${JSON.stringify(fullKey)} at line ${duplicate.line}, column ${duplicate.col} (previously defined at line ${first.line}, column ${first.col})`,
            })
          }
          seen.set(keyNode.value, offset)
          walk(valueNode, [...path, keyNode.value], prior?.children?.[1])
        }
      }
      return
    }
    if (node.type === "array" && node.children) {
      node.children.forEach((item, index) => walk(item, [...path, String(index)], authored?.children?.[index]))
    }
  }
  walk(root, [], original)
}

export function parseConfigData(text: string, configSource: string) {
  assertNoDuplicateJsoncKeys(text, configSource)
  return ConfigPaths.parseExpanded(text, configSource)
}

// Apply only the moves made by the layer projection, preserving unrelated authored text.
export function canonicalBuiltinText(text: string, source: Source, projected: Source): string {
  for (const kind of legacyBuiltinKinds) {
    if (!source.mcp?.[kind] || projected.mcp?.[kind]) continue
    text = patchJsonc(text, null, ["mcp", kind])
    if (source[kind]?.enabled === undefined) text = patchJsonc(text, projected[kind]?.enabled, [kind, "enabled"])
  }
  for (const agent of conversationAgents) {
    const original = source.primary_assistant_capabilities?.[agent]?.mcp_servers
    const current = projected.primary_assistant_capabilities?.[agent]?.mcp_servers
    if (!original || !current) continue
    for (const key of ["enabled", "disabled"] as const) {
      if (original[key]?.length === current[key]?.length) continue
      text = patchJsonc(text, current[key], ["primary_assistant_capabilities", agent, "mcp_servers", key])
      if (key === "disabled") {
        const previous = source.agent?.[agent]?.permission
        const rules = projected.agent?.[agent]?.permission
        if (!isRecord(rules)) continue
        const additions = Object.entries(rules).filter(
          ([tool]) => !isRecord(previous) || !Object.hasOwn(previous, tool),
        )
        text = patchJsonc(text, Object.fromEntries(additions), ["agent", agent, "permission"])
      }
    }
  }
  return text
}

const legacyFields = [
  { path: ["experimental", "continue_loop_on_deny"], schema: z.boolean() },
  { path: ["compaction", "prune"], schema: z.boolean() },
  {
    path: ["compaction", "tool_result"],
    schema: z.strictObject({
      threshold_chars: z.number().int().positive().optional(),
      head_chars: z.number().int().nonnegative().optional(),
      tail_chars: z.number().int().nonnegative().optional(),
    }),
  },
  { path: ["autoupdate"], schema: z.union([z.boolean(), z.literal("notify")]) },
  { path: ["experimental", "disable_paste_summary"], schema: z.boolean() },
  { path: ["experimental", "primary_tools"], schema: z.array(z.string()) },
  ...conversationAgents.flatMap((agent) => [
    {
      path: ["primary_assistant_capabilities", agent, "skill_refs"],
      target: "skills",
      schema: z.array(z.string().trim().min(1)),
    },
    {
      path: ["primary_assistant_capabilities", agent, "mcp_server_refs"],
      target: "mcp_servers",
      schema: z.array(ConversationMcpRef),
    },
  ]),
]

export async function migrateCanonicalConfigText(original: string, origin: ConfigPaths.ParseSource) {
  const filepath = ConfigPaths.source(origin)
  let text = original
  // A reference can itself stand for an unquoted JSON value. Preserve every
  // UTF-16 offset so edits below always copy the exact authored tokens.
  const treeSource = () => maskBareReferences(text)
  let literal = treeSource()
  const syntaxErrors: JsoncParseError[] = []
  let tree = parseTree(literal, syntaxErrors, { allowTrailingComma: true })
  if (syntaxErrors.length === 0) {
    assertNoDuplicateJsoncKeys(text, filepath, true)
  }
  // Malformed sources retain the canonical reader's expanded diagnostic coordinates.
  for (const field of syntaxErrors.length ? [] : legacyFields) {
    const node = tree && findNodeAtLocation(tree, field.path)
    const property = node?.parent
    const key = property?.children?.[0]
    if (!node || !property || !key) continue
    const raw = text.slice(node.offset, node.offset + node.length)
    const checked = field.schema.safeParse(await ConfigPaths.parseText(raw, origin))
    if (!checked.success) {
      throw new InvalidError({
        path: filepath,
        message: `Invalid historical setting at ${field.path.join(".")}`,
        issues: checked.error.issues.map((issue) => ({ ...issue, path: [...field.path, ...issue.path] })),
      })
    }
    if ("target" in field && tree && !findNodeAtLocation(tree, [...field.path.slice(0, -1), field.target])) {
      const replacement =
        node.type === "array" && !node.children?.length
          ? '{ "policy": "explicit" }'
          : `{ "policy": "explicit", "enabled": ${raw} }`
      text = applyEdits(text, [
        { offset: key.offset, length: key.length, content: JSON.stringify(field.target) },
        { offset: node.offset, length: node.length, content: replacement },
      ])
    } else {
      // Remove only this property and its separator. Comments belonging to
      // neighboring settings must survive, including between two properties.
      const scanner = createScanner(literal, true)
      const edits = [{ offset: property.offset, length: property.length, content: "" }]
      const removeSeparatorAfter = (item: { offset: number; length: number }) => {
        scanner.setPosition(item.offset + item.length)
        scanner.scan()
        const offset = scanner.getTokenOffset()
        if (literal[offset] !== ",") return false
        edits.push({ offset, length: 1, content: "" })
        return true
      }
      const siblings = property.parent?.children ?? []
      const previous = siblings[siblings.indexOf(property) - 1]
      if (!removeSeparatorAfter(property) && previous) removeSeparatorAfter(previous)
      text = applyEdits(text, edits)
    }
    literal = treeSource()
    tree = parseTree(literal, [], { allowTrailingComma: true })
  }
  const expanded = await ConfigPaths.substitute(text, origin)
  checkDuplicateKeys(expanded.text, filepath, syntaxErrors.length ? expanded.text : text, syntaxErrors.length ? undefined : tree)
  const source = ConfigPaths.parseExpanded(expanded.text, filepath)
  return { text, source, expanded, changed: text !== original }
}

// RFC 7396-compatible deep merge: null values in the source delete the
// corresponding key from the target, matching patchJsonc's behavior.
export function mergeWithNullDelete(target: unknown, source: Record<string, unknown>): Record<string, unknown>
export function mergeWithNullDelete(target: unknown, source: unknown): unknown
export function mergeWithNullDelete(target: unknown, source: unknown): unknown {
  if (!isRecord(source)) return source
  const result: Record<string, unknown> = isRecord(target) ? { ...target } : {}
  for (const [k, v] of Object.entries(source)) {
    if (v === null) {
      delete result[k]
    } else if (isRecord(v)) {
      result[k] = mergeWithNullDelete(result[k], v)
    } else {
      result[k] = v
    }
  }
  return result
}
