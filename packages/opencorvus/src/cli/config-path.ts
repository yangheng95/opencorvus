import { local } from "./interactive/i18n"
import { envVarIdentity } from "../shell/environment"

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"])

export type ConfigPathSegment = {
  key: string
  literal: boolean
}

export type ParsedConfigPath = {
  raw: string
  segments: readonly ConfigPathSegment[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function invalidPathError(detail?: string): Error {
  return new Error(
    detail
      ? local(`Invalid configuration path: ${detail}`, `配置路径无效：${detail}`)
      : local("Invalid configuration path", "配置路径无效"),
  )
}

/**
 * Lossless configuration path parser shared by `config get`, `config set`,
 * and `config unset`. Supports:
 * - dot-separated segments (`provider.di2.models`)
 * - backslash-escaped literal dots/backslashes (`provider.di2.models.v1\.5`)
 * - quoted bracket literal segments (`provider.di2.models["v1.5"]` or `['v1.5']`)
 */
export function parseConfigPath(raw: string): ParsedConfigPath {
  if (!raw || typeof raw !== "string" || !raw.trim()) throw invalidPathError()
  const segments: ConfigPathSegment[] = []
  let index = 0
  let expectSegment = true

  while (index < raw.length) {
    const ch = raw[index]!
    if (ch === ".") {
      if (expectSegment || index === raw.length - 1) throw invalidPathError()
      expectSegment = true
      index += 1
      continue
    }
    if (ch === "[") {
      if (index + 1 >= raw.length) throw invalidPathError("unterminated bracket segment")
      const quote = raw[index + 1]!
      if (quote !== '"' && quote !== "'") {
        throw invalidPathError('bracket segment must use quoted string syntax like ["v1.5"]')
      }
      let cursor = index + 2
      let key = ""
      let closed = false
      while (cursor < raw.length) {
        const c = raw[cursor]!
        if (c === "\\") {
          if (cursor + 1 >= raw.length) throw invalidPathError("unterminated escape sequence")
          key += raw[cursor + 1]!
          cursor += 2
          continue
        }
        if (c === quote) {
          closed = true
          cursor += 1
          break
        }
        key += c
        cursor += 1
      }
      if (!closed || raw[cursor] !== "]") throw invalidPathError("unterminated bracket segment")
      if (!key || FORBIDDEN_SEGMENTS.has(key)) throw invalidPathError()
      segments.push({ key, literal: true })
      index = cursor + 1
      expectSegment = false
      if (index < raw.length && raw[index] !== "." && raw[index] !== "[") {
        throw invalidPathError("expected '.' or '[' after bracket segment")
      }
      continue
    }
    if (!expectSegment) throw invalidPathError()
    let key = ""
    let escaped = false
    while (index < raw.length) {
      const c = raw[index]!
      if (c === "." || c === "[") break
      if (c === "]") throw invalidPathError("unexpected ']'")
      if (c === "\\") {
        if (index + 1 >= raw.length) throw invalidPathError("trailing escape character")
        key += raw[index + 1]!
        escaped = true
        index += 2
        continue
      }
      key += c
      index += 1
    }
    if (!key || (!escaped && !key.trim()) || FORBIDDEN_SEGMENTS.has(key)) throw invalidPathError()
    segments.push({ key, literal: escaped })
    expectSegment = false
  }

  if (segments.length === 0 || expectSegment) throw invalidPathError()
  return { raw, segments }
}

export function formatConfigPath(segments: readonly ConfigPathSegment[]): string {
  let out = ""
  for (const segment of segments) {
    const needsBracket = /[.\[\]\\'"]/.test(segment.key)
    if (needsBracket) {
      out += `[${JSON.stringify(segment.key)}]`
    } else {
      out += out ? `.${segment.key}` : segment.key
    }
  }
  return out
}

/**
 * Detect when an unescaped dot-separated segment splits an existing dotted key
 * in the target object (for example, `provider.di2.models.v1.5` when `models`
 * contains `"v1.5"` rather than `"v1"`). Throws an explicit path error instead
 * of silently missing or materializing a phantom parent object.
 */
export function assertNoAmbiguousDottedKey(root: unknown, parsed: ParsedConfigPath): void {
  let current: unknown = root
  const { segments } = parsed
  for (let i = 0; i < segments.length; i++) {
    if (!isRecord(current)) return
    const segment = segments[i]!
    if (Object.hasOwn(current, segment.key)) {
      current = current[segment.key]
      continue
    }
    if (segment.literal) return
    // Check whether combining this unescaped segment with following unescaped
    // segments matches an existing dotted key at this exact level.
    let combined = segment.key
    for (let j = i + 1; j < segments.length; j++) {
      const next = segments[j]!
      if (next.literal) break
      combined += `.${next.key}`
      if (Object.hasOwn(current, combined)) {
        const suggestedSegments: ConfigPathSegment[] = [
          ...segments.slice(0, i),
          { key: combined, literal: true },
          ...segments.slice(j + 1),
        ]
        const suggested = formatConfigPath(suggestedSegments)
        throw new Error(
          local(
            `Ambiguous configuration path "${parsed.raw}": key "${combined}" contains a dot. Use literal segment syntax: ${suggested}`,
            `配置路径“${parsed.raw}”存在歧义：键名“${combined}”包含点号，请改用字面段语法：${suggested}`,
          ),
        )
      }
    }
    return
  }
}

function resolveSegmentKey(
  current: Record<string, unknown>,
  parsed: ParsedConfigPath,
  index: number,
): string | undefined {
  const key = parsed.segments[index]!.key
  if (Object.hasOwn(current, key)) return key
  if (index === 2 && parsed.segments[0]?.key === "local_environment" && parsed.segments[1]?.key === "variables") {
    const target = envVarIdentity(key)
    return Object.keys(current).find((candidate) => envVarIdentity(candidate) === target)
  }
  return undefined
}

export function resolveConfigPathKey(root: unknown, parsed: ParsedConfigPath): ParsedConfigPath {
  let current: unknown = root
  const resolved = parsed.segments.map((segment, index) => {
    if (!isRecord(current)) return segment
    const matched = resolveSegmentKey(current, parsed, index)
    if (!matched) {
      current = undefined
      return segment
    }
    current = current[matched]
    return matched === segment.key ? segment : { ...segment, key: matched }
  })
  return { ...parsed, segments: resolved }
}

export function hasConfigPath(root: unknown, parsed: ParsedConfigPath): boolean {
  let current: unknown = root
  for (let i = 0; i < parsed.segments.length; i++) {
    if (!isRecord(current)) return false
    const matched = resolveSegmentKey(current, parsed, i)
    if (!matched) return false
    current = current[matched]
  }
  return true
}

export function readConfigPath(root: unknown, parsed: ParsedConfigPath): unknown {
  let current: unknown = root
  for (let i = 0; i < parsed.segments.length; i++) {
    if (!isRecord(current)) return null
    const matched = resolveSegmentKey(current, parsed, i)
    if (!matched) return null
    current = current[matched]
  }
  return current ?? null
}

export function buildConfigPatch(parsed: ParsedConfigPath, value: unknown): Record<string, unknown> {
  return parsed.segments.reduceRight<unknown>((child, { key }) => ({ [key]: child }), value) as Record<string, unknown>
}
