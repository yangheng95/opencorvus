/**
 * Content-profile column width budgeting for interactive tables (Slice CL-05).
 * Prevents unbreakable long paths/URLs/IDs from hogging auto-table min-content
 * width and crushing natural-language prose columns into ultra-narrow strips,
 * without hardcoding any column names.
 */

export type TableColumnLayoutRole = "compact" | "token" | "prose"

export interface TableColumnProfile {
  role: TableColumnLayoutRole
  maxLength: number
  longestUnbrokenToken: number
  hasMultiWordLongText: boolean
}

const LONG_PROSE_CHAR_THRESHOLD = 40
const LONG_TOKEN_CHAR_THRESHOLD = 22

export function longestWhitespaceToken(value: string): number {
  let longest = 0
  let current = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    const isSpace = ch === 32 || ch === 9 || ch === 10 || ch === 13
    if (isSpace) {
      if (current > longest) longest = current
      current = 0
    } else {
      current += 1
    }
  }
  if (current > longest) longest = current
  return longest
}

export function classifyTableColumn(values: readonly string[]): TableColumnProfile {
  let maxLength = 0
  let longestUnbrokenToken = 0
  let hasMultiWordLongText = false

  for (const raw of values) {
    const text = raw.trim()
    if (!text) continue
    if (text.length > maxLength) maxLength = text.length
    const token = longestWhitespaceToken(text)
    if (token > longestUnbrokenToken) longestUnbrokenToken = token
    if (text.length >= LONG_PROSE_CHAR_THRESHOLD && /\s/.test(text) && token < text.length * 0.7) {
      hasMultiWordLongText = true
    }
  }

  if (hasMultiWordLongText) {
    return { role: "prose", maxLength, longestUnbrokenToken, hasMultiWordLongText }
  }
  if (longestUnbrokenToken >= LONG_TOKEN_CHAR_THRESHOLD) {
    return { role: "token", maxLength, longestUnbrokenToken, hasMultiWordLongText }
  }
  return { role: "compact", maxLength, longestUnbrokenToken, hasMultiWordLongText }
}

export function computeTableColumnRoles(
  columnIds: readonly string[],
  rows: readonly Record<string, unknown>[],
): Record<string, TableColumnLayoutRole> {
  const result: Record<string, TableColumnLayoutRole> = {}
  for (const id of columnIds) {
    const values = rows.map((row) => {
      const value = row[id]
      if (value === null || value === undefined) return ""
      return String(value)
    })
    result[id] = classifyTableColumn(values).role
  }
  return result
}
