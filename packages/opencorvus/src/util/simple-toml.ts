export type TomlValue = string | number | boolean | TomlValue[] | TomlTable
export interface TomlTable {
  [key: string]: TomlValue
}

const MAX_NESTING_DEPTH = 32

function isRecord(value: unknown): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

class TomlParser {
  private index = 0
  private readonly length: number

  constructor(private readonly input: string) {
    this.length = input.length
  }

  parseDocument(): TomlTable {
    const root: TomlTable = Object.create(null)
    let currentTable: TomlTable = root

    while (this.index < this.length) {
      this.skipWhitespaceAndComments(true)
      if (this.index >= this.length) break

      const ch = this.input[this.index]!
      if (ch === "[") {
        const isArrayTable = this.input[this.index + 1] === "["
        this.index += isArrayTable ? 2 : 1
        const path = this.parseKeyPath()
        this.skipInlineSpace()
        if (isArrayTable) {
          if (this.input[this.index] !== "]" || this.input[this.index + 1] !== "]") {
            throw new Error(`Expected ']]' closing TOML array table at offset ${this.index}`)
          }
          this.index += 2
          currentTable = this.ensureArrayTableTarget(root, path)
        } else {
          if (this.input[this.index] !== "]") {
            throw new Error(`Expected ']' closing TOML table header at offset ${this.index}`)
          }
          this.index += 1
          currentTable = this.ensureTableTarget(root, path)
        }
        this.consumeLineRemainder()
        continue
      }

      const keyPath = this.parseKeyPath()
      this.skipInlineSpace()
      if (this.input[this.index] !== "=") {
        throw new Error(`Expected '=' after TOML key at offset ${this.index}`)
      }
      this.index += 1
      this.skipInlineSpace()
      const value = this.parseValue(0)
      this.assignKeyPath(currentTable, keyPath, value)
      this.consumeLineRemainder()
    }

    return this.toPlainObject(root)
  }

  private toPlainObject(table: TomlTable): TomlTable {
    const plain: TomlTable = {}
    for (const [key, val] of Object.entries(table)) {
      if (Array.isArray(val)) {
        plain[key] = val.map((item) => (isRecord(item) ? this.toPlainObject(item) : item))
      } else if (isRecord(val)) {
        plain[key] = this.toPlainObject(val)
      } else {
        plain[key] = val
      }
    }
    return plain
  }

  private ensureTableTarget(root: TomlTable, path: readonly string[]): TomlTable {
    if (path.length > MAX_NESTING_DEPTH) throw new Error("TOML table path exceeds maximum nesting depth")
    let cursor = root
    for (const segment of path) {
      const existing = cursor[segment]
      if (existing === undefined) {
        const created: TomlTable = Object.create(null)
        cursor[segment] = created
        cursor = created
      } else if (Array.isArray(existing)) {
        const last = existing[existing.length - 1]
        if (!isRecord(last)) throw new Error(`TOML key conflict at '${segment}'`)
        cursor = last
      } else if (isRecord(existing)) {
        cursor = existing
      } else {
        throw new Error(`TOML key conflict at '${segment}'`)
      }
    }
    return cursor
  }

  private ensureArrayTableTarget(root: TomlTable, path: readonly string[]): TomlTable {
    if (path.length === 0 || path.length > MAX_NESTING_DEPTH) {
      throw new Error("Invalid TOML array-of-tables path")
    }
    const parent = this.ensureTableTarget(root, path.slice(0, -1))
    const leaf = path[path.length - 1]!
    const existing = parent[leaf]
    const entry: TomlTable = Object.create(null)
    if (existing === undefined) {
      parent[leaf] = [entry]
    } else if (Array.isArray(existing)) {
      existing.push(entry)
    } else {
      throw new Error(`TOML array table conflict at '${leaf}'`)
    }
    return entry
  }

  private assignKeyPath(target: TomlTable, path: readonly string[], value: TomlValue): void {
    if (path.length === 0 || path.length > MAX_NESTING_DEPTH) {
      throw new Error("Invalid TOML assignment key path")
    }
    const parent = this.ensureTableTarget(target, path.slice(0, -1))
    const leaf = path[path.length - 1]!
    parent[leaf] = value
  }

  private parseKeyPath(): string[] {
    const keys: string[] = []
    while (true) {
      this.skipInlineSpace()
      keys.push(this.parseSingleKey())
      this.skipInlineSpace()
      if (this.input[this.index] === ".") {
        this.index += 1
        continue
      }
      break
    }
    return keys
  }

  private parseSingleKey(): string {
    const ch = this.input[this.index]
    if (ch === '"') return this.parseBasicString(false)
    if (ch === "'") return this.parseLiteralString(false)
    const start = this.index
    while (this.index < this.length && /[A-Za-z0-9_-]/.test(this.input[this.index]!)) {
      this.index += 1
    }
    if (this.index === start) {
      throw new Error(`Expected TOML key at offset ${this.index}`)
    }
    return this.input.slice(start, this.index)
  }

  private parseValue(depth: number): TomlValue {
    if (depth > MAX_NESTING_DEPTH) throw new Error("TOML value exceeds maximum nesting depth")
    const ch = this.input[this.index]
    if (ch === undefined) throw new Error("Unexpected end of TOML input")

    if (ch === '"') {
      if (this.input.startsWith('"""', this.index)) return this.parseBasicString(true)
      return this.parseBasicString(false)
    }
    if (ch === "'") {
      if (this.input.startsWith("'''", this.index)) return this.parseLiteralString(true)
      return this.parseLiteralString(false)
    }
    if (ch === "[") return this.parseArray(depth + 1)
    if (ch === "{") return this.parseInlineTable(depth + 1)

    const token = this.readScalarToken()
    if (token === "true") return true
    if (token === "false") return false
    if (/^[+-]?\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?$/.test(token)) {
      const normalized = Number(token.replaceAll("_", ""))
      if (Number.isFinite(normalized)) return normalized
    }
    if (/^0x[0-9a-fA-F_]+$/.test(token) || /^0o[0-7_]+$/.test(token) || /^0b[01_]+$/.test(token)) {
      const normalized = Number(token.replaceAll("_", ""))
      if (Number.isFinite(normalized)) return normalized
    }
    // Date-time literals are preserved as ISO strings for read-only metadata compatibility.
    if (/^\d{4}-\d{2}-\d{2}/.test(token) || /^\d{2}:\d{2}:\d{2}/.test(token)) {
      return token
    }
    throw new Error(`Unsupported TOML scalar '${token}' at offset ${this.index}`)
  }

  private readScalarToken(): string {
    const start = this.index
    while (this.index < this.length) {
      const ch = this.input[this.index]!
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "#" || ch === "," || ch === "]" || ch === "}") {
        break
      }
      this.index += 1
    }
    if (this.index === start) throw new Error(`Expected TOML value at offset ${this.index}`)
    return this.input.slice(start, this.index)
  }

  private parseArray(depth: number): TomlValue[] {
    this.index += 1 // skip '['
    const items: TomlValue[] = []
    while (true) {
      this.skipWhitespaceAndComments(true)
      if (this.index >= this.length) throw new Error("Unterminated TOML array")
      if (this.input[this.index] === "]") {
        this.index += 1
        return items
      }
      items.push(this.parseValue(depth))
      this.skipWhitespaceAndComments(true)
      if (this.input[this.index] === ",") {
        this.index += 1
        continue
      }
      if (this.input[this.index] === "]") {
        this.index += 1
        return items
      }
      throw new Error(`Expected ',' or ']' in TOML array at offset ${this.index}`)
    }
  }

  private parseInlineTable(depth: number): TomlTable {
    this.index += 1 // skip '{'
    const table: TomlTable = Object.create(null)
    while (true) {
      this.skipWhitespaceAndComments(true)
      if (this.index >= this.length) throw new Error("Unterminated TOML inline table")
      if (this.input[this.index] === "}") {
        this.index += 1
        return table
      }
      const keyPath = this.parseKeyPath()
      this.skipInlineSpace()
      if (this.input[this.index] !== "=") {
        throw new Error(`Expected '=' in TOML inline table at offset ${this.index}`)
      }
      this.index += 1
      this.skipInlineSpace()
      const value = this.parseValue(depth)
      this.assignKeyPath(table, keyPath, value)
      this.skipWhitespaceAndComments(true)
      if (this.input[this.index] === ",") {
        this.index += 1
        continue
      }
      if (this.input[this.index] === "}") {
        this.index += 1
        return table
      }
      throw new Error(`Expected ',' or '}' in TOML inline table at offset ${this.index}`)
    }
  }

  private parseBasicString(multiline: boolean): string {
    this.index += multiline ? 3 : 1
    if (multiline) {
      if (this.input[this.index] === "\r" && this.input[this.index + 1] === "\n") this.index += 2
      else if (this.input[this.index] === "\n") this.index += 1
    }
    let out = ""
    while (this.index < this.length) {
      if (multiline && this.input.startsWith('"""', this.index)) {
        this.index += 3
        while (this.input[this.index] === '"' && out.length < 2) {
          // Handle up to two extra quotes adjacent to closing delimiter per TOML 1.0
          out += '"'
          this.index += 1
        }
        return out
      }
      const ch = this.input[this.index]!
      if (!multiline && ch === '"') {
        this.index += 1
        return out
      }
      if (!multiline && (ch === "\n" || ch === "\r")) {
        throw new Error("Newline is not allowed in single-line TOML string")
      }
      if (ch === "\\") {
        this.index += 1
        if (multiline && (this.input[this.index] === " " || this.input[this.index] === "\t" || this.input[this.index] === "\r" || this.input[this.index] === "\n")) {
          while (this.index < this.length && /[ \t\r\n]/.test(this.input[this.index]!)) this.index += 1
          continue
        }
        const esc = this.input[this.index]
        this.index += 1
        switch (esc) {
          case '"':
            out += '"'
            break
          case "\\":
            out += "\\"
            break
          case "b":
            out += "\b"
            break
          case "f":
            out += "\f"
            break
          case "n":
            out += "\n"
            break
          case "r":
            out += "\r"
            break
          case "t":
            out += "\t"
            break
          case "u":
          case "U": {
            const hexLen = esc === "u" ? 4 : 8
            const hex = this.input.slice(this.index, this.index + hexLen)
            if (hex.length !== hexLen || !/^[0-9a-fA-F]+$/.test(hex)) {
              throw new Error(`Invalid TOML unicode escape \\${esc}${hex}`)
            }
            this.index += hexLen
            out += String.fromCodePoint(Number.parseInt(hex, 16))
            break
          }
          default:
            throw new Error(`Unsupported TOML escape sequence \\${esc ?? ""}`)
        }
        continue
      }
      out += ch
      this.index += 1
    }
    throw new Error("Unterminated TOML basic string")
  }

  private parseLiteralString(multiline: boolean): string {
    this.index += multiline ? 3 : 1
    if (multiline) {
      if (this.input[this.index] === "\r" && this.input[this.index + 1] === "\n") this.index += 2
      else if (this.input[this.index] === "\n") this.index += 1
    }
    const delimiter = multiline ? "'''" : "'"
    const end = this.input.indexOf(delimiter, this.index)
    if (end === -1) throw new Error("Unterminated TOML literal string")
    const content = this.input.slice(this.index, end)
    if (!multiline && /[\r\n]/.test(content)) {
      throw new Error("Newline is not allowed in single-line TOML literal string")
    }
    this.index = end + delimiter.length
    return content
  }

  private skipInlineSpace(): void {
    while (this.index < this.length && (this.input[this.index] === " " || this.input[this.index] === "\t")) {
      this.index += 1
    }
  }

  private skipWhitespaceAndComments(includeNewlines: boolean): void {
    while (this.index < this.length) {
      const ch = this.input[this.index]!
      if (ch === " " || ch === "\t" || (includeNewlines && (ch === "\n" || ch === "\r"))) {
        this.index += 1
        continue
      }
      if (ch === "#") {
        while (this.index < this.length && this.input[this.index] !== "\n") {
          this.index += 1
        }
        continue
      }
      break
    }
  }

  private consumeLineRemainder(): void {
    this.skipInlineSpace()
    if (this.index >= this.length) return
    const ch = this.input[this.index]!
    if (ch === "#") {
      while (this.index < this.length && this.input[this.index] !== "\n") {
        this.index += 1
      }
    }
    if (this.index >= this.length) return
    if (this.input[this.index] === "\r") this.index += 1
    if (this.input[this.index] === "\n") {
      this.index += 1
      return
    }
    throw new Error(`Unexpected trailing token '${this.input[this.index]}' at offset ${this.index}`)
  }
}

export function parseSimpleToml(source: string): TomlTable {
  const stripped = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  return new TomlParser(stripped).parseDocument()
}
