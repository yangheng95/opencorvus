/**
 * Single-source safe Excel formula validator for `office.spreadsheet@1` expression cells.
 * Permits pure calculation, financial, statistical, logical, lookup, text, and date functions
 * plus intra-workbook cell/range/sheet references; rejects external links, volatile network/command
 * functions, and malformed syntax before invoking the native OfficeCLI evaluator.
 */

// Declare each calculation once using its workbook spelling (MS-XLSX §2.2.3).
// OfficeCLI takes and returns the corresponding unqualified function name.
const EXCEL_FUNCTION_NAMES = new Map<string, string>()
for (const stored of [
  // Aggregation & Math
  "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "SUMSQ",
  "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS",
  "AVERAGE", "AVERAGEA", "AVERAGEIF", "AVERAGEIFS",
  "MIN", "MINA", "_xlfn.MINIFS", "MAX", "MAXA", "_xlfn.MAXIFS",
  "MEDIAN", "MODE", "STDEV", "_xlfn.STDEV.S", "_xlfn.STDEV.P", "STDEVP", "VAR", "_xlfn.VAR.S", "_xlfn.VAR.P", "VARP",
  "PERCENTILE", "_xlfn.PERCENTILE.INC", "_xlfn.PERCENTILE.EXC", "QUARTILE", "_xlfn.QUARTILE.INC", "_xlfn.QUARTILE.EXC",
  "RANK", "_xlfn.RANK.EQ", "_xlfn.RANK.AVG", "LARGE", "SMALL",
  "CORREL", "_xlfn.COVARIANCE.P", "_xlfn.COVARIANCE.S", "SLOPE", "INTERCEPT", "RSQ", "FORECAST", "TREND",
  "PRODUCT", "ABS", "SIGN", "ROUND", "ROUNDUP", "ROUNDDOWN", "MROUND", "CEILING", "FLOOR", "INT", "TRUNC",
  "MOD", "POWER", "SQRT", "EXP", "LN", "LOG", "LOG10", "PI", "SUBTOTAL",
  // Logic & Error Handling
  "IF", "_xlfn.IFS", "_xlfn.SWITCH", "IFERROR", "_xlfn.IFNA", "AND", "OR", "NOT", "_xlfn.XOR", "TRUE", "FALSE",
  "ISBLANK", "ISERROR", "ISNA", "ISNUMBER", "ISTEXT", "ISLOGICAL", "N",
  // Financial Modeling
  "NPV", "XNPV", "IRR", "XIRR", "MIRR", "PMT", "PPMT", "IPMT", "PV", "FV", "RATE", "NPER", "SLN", "DDB", "SYD", "EFFECT", "NOMINAL",
  // Lookup & Dynamic Arrays
  "VLOOKUP", "HLOOKUP", "_xlfn.XLOOKUP", "INDEX", "MATCH", "_xlfn.XMATCH", "CHOOSE", "LOOKUP",
  "_xlfn._xlws.FILTER", "_xlfn._xlws.SORT", "_xlfn.SORTBY", "_xlfn.UNIQUE", "TRANSPOSE", "ROWS", "COLUMNS",
  // Text
  "LEFT", "RIGHT", "MID", "LEN", "FIND", "SEARCH", "SUBSTITUTE", "REPLACE", "TRIM",
  "UPPER", "LOWER", "PROPER", "_xlfn.CONCAT", "CONCATENATE", "_xlfn.TEXTJOIN", "TEXT", "VALUE", "EXACT", "REPT",
  // Date & Time
  "DATE", "DATEVALUE", "YEAR", "MONTH", "DAY", "WEEKDAY", "WEEKNUM", "_xlfn.DAYS", "DATEDIF",
  "EDATE", "EOMONTH", "NETWORKDAYS", "WORKDAY", "YEARFRAC", "TODAY",
]) {
  const name = stored.replace(/^_xlfn\.(?:_xlws\.)?/, "")
  EXCEL_FUNCTION_NAMES.set(stored.toUpperCase(), name)
  EXCEL_FUNCTION_NAMES.set(name, name)
}

const BLOCKED_EXCEL_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /[\u0000-\u001f\u007f]/, reason: "formula must not contain control characters or line breaks" },
  { pattern: /\[[^\]]*\]/, reason: "external workbook bracket references are outside this profile" },
  { pattern: /(?:https?|ftp|file):\/\//i, reason: "external URLs are outside this profile" },
  { pattern: /\\\\/, reason: "UNC filesystem paths are outside this profile" },
]

function normalizeExcelExpression(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed
}

export function validateSafeExcelFormula(raw: string): { ok: true; formula: string } | { ok: false; message: string } {
  const formula = normalizeExcelExpression(raw)
  if (!formula) return { ok: false, message: "formula expression must not be empty" }
  if (formula.length > 1_000) return { ok: false, message: "formula expression exceeds 1000 characters" }

  for (const { pattern, reason } of BLOCKED_EXCEL_PATTERNS) {
    if (pattern.test(formula)) return { ok: false, message: reason }
  }

  // Match at the scanner's current position, outside strings and quoted sheet names.
  const call = /\b[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()/y
  let normalized = ""
  let copied = 0
  let inDouble = false
  let inSingle = false
  let parenDepth = 0

  for (let i = 0; i < formula.length; i++) {
    const ch = formula[i]!
    if (inDouble) {
      if (ch === '"') {
        if (formula[i + 1] === '"') {
          i++
          continue
        }
        inDouble = false
      }
      continue
    }
    if (inSingle) {
      if (ch === "'") {
        if (formula[i + 1] === "'") {
          i++
          continue
        }
        inSingle = false
      }
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === "(") parenDepth++
    else if (ch === ")") {
      parenDepth--
      if (parenDepth < 0) return { ok: false, message: "formula has an unmatched closing parenthesis" }
    }
    call.lastIndex = i
    const token = call.exec(formula)?.[0]
    if (!token) continue
    const key = token.toUpperCase()
    const name = EXCEL_FUNCTION_NAMES.get(key)
    if (!name) {
      return { ok: false, message: `formula function "${token}" is outside the safe Excel calculation allowlist` }
    }
    if (key !== name) {
      normalized += formula.slice(copied, i) + name
      copied = call.lastIndex
    }
    i = call.lastIndex - 1
  }

  if (inDouble) return { ok: false, message: "formula has an unterminated double-quoted string" }
  if (inSingle) return { ok: false, message: "formula has an unterminated single-quoted sheet name" }
  if (parenDepth !== 0) return { ok: false, message: "formula has unbalanced parentheses" }

  return { ok: true, formula: normalized + formula.slice(copied) }
}
