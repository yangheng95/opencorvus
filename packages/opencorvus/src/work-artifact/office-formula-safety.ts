/**
 * Single-source safe Excel formula validator for `office.spreadsheet@1` expression cells.
 * Permits pure calculation, financial, statistical, logical, lookup, text, and date functions
 * plus intra-workbook cell/range/sheet references; rejects external links, volatile network/command
 * functions, and malformed syntax before invoking the native OfficeCLI evaluator.
 */

const ALLOWED_EXCEL_FUNCTIONS = new Set([
  // Aggregation & Math
  "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "SUMSQ",
  "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS",
  "AVERAGE", "AVERAGEA", "AVERAGEIF", "AVERAGEIFS",
  "MIN", "MINA", "MINIFS", "MAX", "MAXA", "MAXIFS",
  "MEDIAN", "MODE", "STDEV", "STDEV.S", "STDEV.P", "STDEVP", "VAR", "VAR.S", "VAR.P", "VARP",
  "PERCENTILE", "PERCENTILE.INC", "PERCENTILE.EXC", "QUARTILE", "QUARTILE.INC", "QUARTILE.EXC",
  "RANK", "RANK.EQ", "RANK.AVG", "LARGE", "SMALL",
  "CORREL", "COVARIANCE.P", "COVARIANCE.S", "SLOPE", "INTERCEPT", "RSQ", "FORECAST", "TREND",
  "PRODUCT", "ABS", "SIGN", "ROUND", "ROUNDUP", "ROUNDDOWN", "MROUND", "CEILING", "FLOOR", "INT", "TRUNC",
  "MOD", "POWER", "SQRT", "EXP", "LN", "LOG", "LOG10", "PI", "SUBTOTAL",
  // Logic & Error Handling
  "IF", "IFS", "SWITCH", "IFERROR", "IFNA", "AND", "OR", "NOT", "XOR", "TRUE", "FALSE",
  "ISBLANK", "ISERROR", "ISNA", "ISNUMBER", "ISTEXT", "ISLOGICAL", "N",
  // Financial Modeling
  "NPV", "XNPV", "IRR", "XIRR", "MIRR", "PMT", "PPMT", "IPMT", "PV", "FV", "RATE", "NPER", "SLN", "DDB", "SYD", "EFFECT", "NOMINAL",
  // Lookup & Dynamic Arrays
  "VLOOKUP", "HLOOKUP", "XLOOKUP", "INDEX", "MATCH", "XMATCH", "CHOOSE", "LOOKUP",
  "FILTER", "SORT", "SORTBY", "UNIQUE", "TRANSPOSE", "ROWS", "COLUMNS",
  // Text
  "LEFT", "RIGHT", "MID", "LEN", "FIND", "SEARCH", "SUBSTITUTE", "REPLACE", "TRIM",
  "UPPER", "LOWER", "PROPER", "CONCAT", "CONCATENATE", "TEXTJOIN", "TEXT", "VALUE", "EXACT", "REPT",
  // Date & Time
  "DATE", "DATEVALUE", "YEAR", "MONTH", "DAY", "WEEKDAY", "WEEKNUM", "DAYS", "DATEDIF",
  "EDATE", "EOMONTH", "NETWORKDAYS", "WORKDAY", "YEARFRAC", "TODAY",
])

const BLOCKED_EXCEL_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /[\u0000-\u001f\u007f]/, reason: "formula must not contain control characters or line breaks" },
  { pattern: /\[[^\]]*\]/, reason: "external workbook bracket references are outside this profile" },
  { pattern: /(?:https?|ftp|file):\/\//i, reason: "external URLs are outside this profile" },
  { pattern: /\\\\/, reason: "UNC filesystem paths are outside this profile" },
]

export function normalizeExcelExpression(raw: string): string {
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

  // Strip quoted string literals and quoted sheet identifiers while verifying balanced quotes & parentheses.
  let stripped = ""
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
      stripped += " "
      continue
    }
    if (ch === "'") {
      inSingle = true
      stripped += " "
      continue
    }
    if (ch === "(") parenDepth++
    else if (ch === ")") {
      parenDepth--
      if (parenDepth < 0) return { ok: false, message: "formula has an unmatched closing parenthesis" }
    }
    stripped += ch
  }

  if (inDouble) return { ok: false, message: "formula has an unterminated double-quoted string" }
  if (inSingle) return { ok: false, message: "formula has an unterminated single-quoted sheet name" }
  if (parenDepth !== 0) return { ok: false, message: "formula has unbalanced parentheses" }

  // Inspect every function call token `NAME(`
  const fnPattern = /\b([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g
  for (const match of stripped.matchAll(fnPattern)) {
    const name = match[1]!.toUpperCase()
    if (!ALLOWED_EXCEL_FUNCTIONS.has(name)) {
      return {
        ok: false,
        message: `formula function "${match[1]}" is outside the safe Excel calculation allowlist`,
      }
    }
  }

  return { ok: true, formula }
}
