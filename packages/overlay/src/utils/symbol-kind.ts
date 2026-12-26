import { t } from "./i18n"

const SYMBOL_KIND_KEYS: Record<string, string> = {
  file: "file_editor.symbol_kind.file",
  module: "file_editor.symbol_kind.module",
  namespace: "file_editor.symbol_kind.namespace",
  package: "file_editor.symbol_kind.package",
  class: "file_editor.symbol_kind.class",
  method: "file_editor.symbol_kind.method",
  property: "file_editor.symbol_kind.property",
  field: "file_editor.symbol_kind.field",
  constructor: "file_editor.symbol_kind.constructor",
  enum: "file_editor.symbol_kind.enum",
  interface: "file_editor.symbol_kind.interface",
  function: "file_editor.symbol_kind.function",
  variable: "file_editor.symbol_kind.variable",
  const: "file_editor.symbol_kind.constant",
  constant: "file_editor.symbol_kind.constant",
  string: "file_editor.symbol_kind.string",
  number: "file_editor.symbol_kind.number",
  boolean: "file_editor.symbol_kind.boolean",
  array: "file_editor.symbol_kind.array",
  object: "file_editor.symbol_kind.object",
  key: "file_editor.symbol_kind.key",
  null: "file_editor.symbol_kind.null",
  enummember: "file_editor.symbol_kind.enum_member",
  "enum-member": "file_editor.symbol_kind.enum_member",
  "enum member": "file_editor.symbol_kind.enum_member",
  struct: "file_editor.symbol_kind.struct",
  event: "file_editor.symbol_kind.event",
  operator: "file_editor.symbol_kind.operator",
  type: "file_editor.symbol_kind.type_parameter",
  typeparameter: "file_editor.symbol_kind.type_parameter",
  "type-parameter": "file_editor.symbol_kind.type_parameter",
  "type parameter": "file_editor.symbol_kind.type_parameter",
  alias: "file_editor.symbol_kind.type_alias",
  "type-alias": "file_editor.symbol_kind.type_alias",
  "type alias": "file_editor.symbol_kind.type_alias",
}

export function localizedSymbolKindLabel(kind: string, detail?: string): string {
  const raw = (detail || kind).trim()
  if (!raw) return ""
  const normalized = raw.toLowerCase()
  const key = SYMBOL_KIND_KEYS[normalized] ?? SYMBOL_KIND_KEYS[kind.trim().toLowerCase()]
  return key ? t(key) : raw
}
