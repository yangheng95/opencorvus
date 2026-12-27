/**
 * Single-source safe Excel formula validator for `office.spreadsheet@1` expression cells.
 * Permits pure calculation, financial, statistical, logical, lookup, text, and date functions
 * plus intra-workbook cell/range/sheet references; rejects external links, volatile network/command
 * functions, and malformed syntax before invoking the native OfficeCLI evaluator.
 */

// Declare each calculation once using its workbook spelling (MS-XLSX §2.2.3).
// OfficeCLI takes and returns the corresponding unqualified function name.
const EXCEL_FUNCTION_NAMES = new Map<string, { name: string; stored: string }>()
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
  const entry = { name, stored }
  EXCEL_FUNCTION_NAMES.set(stored.toUpperCase(), entry)
  EXCEL_FUNCTION_NAMES.set(name, entry)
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

/** The native evaluator removes the exact storage prefix even inside quoted
 * text. Preserve that text as a single operand using Excel concatenation. */
export function excelTextLiteral(value: string): string {
  const quoted = '"' + value.replaceAll('"', '""') + '"'
  return quoted.includes("_xlfn.") ? "(" + quoted.replaceAll("_xlfn.", '_xlfn"&".') + ")" : quoted
}

export function validateSafeExcelFormula(raw: string): { ok: true; formula: string } | { ok: false; message: string } {
  const formula = normalizeExcelExpression(raw)
  if (!formula) return { ok: false, message: "formula expression must not be empty" }
  if (formula.length > 1_000) return { ok: false, message: "formula expression exceeds 1000 characters" }

  for (const { pattern, reason } of BLOCKED_EXCEL_PATTERNS) {
    if (pattern.test(formula)) return { ok: false, message: reason }
  }

  let normalized = ""
  let copied = 0
  const issue = scanExcelFormula(formula, (token, offset, kind) => {
    if (kind === "text") {
      normalized += formula.slice(copied, offset) + excelTextLiteral(token.slice(1, -1).replaceAll('""', '"'))
      copied = offset + token.length
      return
    }
    const key = token.toUpperCase()
    const entry = EXCEL_FUNCTION_NAMES.get(key)
    if (!entry) return `formula function "${token}" is outside the safe Excel calculation allowlist`
    if (key !== entry.name) {
      normalized += formula.slice(copied, offset) + entry.name
      copied = offset + token.length
    }
  })
  if (issue) return { ok: false, message: issue }
  const normalizedFormula = normalized + formula.slice(copied)
  const syntaxIssue = validateExcelExpressionSyntax(normalizedFormula)
  if (syntaxIssue) return { ok: false, message: syntaxIssue }
  return { ok: true, formula: normalizedFormula }
}

type ExcelToken = {
  kind: "operand" | "call" | "lparen" | "rparen" | "lbrace" | "rbrace" | "comma" | "semicolon" | "percent" | "plusminus" | "binop"
  value: string
  literal?: "number" | "text" | "boolean" | "error"
}

function tokenizeExcelFormula(formula: string): { ok: true; tokens: ExcelToken[] } | { ok: false; message: string } {
  const tokens: ExcelToken[] = []
  let i = 0
  while (i < formula.length) {
    const ch = formula[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '"') {
      let j = i + 1
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            j += 2
            continue
          }
          break
        }
        j++
      }
      if (j >= formula.length) return { ok: false, message: "formula has an unterminated double-quoted string" }
      tokens.push({ kind: "operand", value: formula.slice(i, j + 1), literal: "text" })
      i = j + 1
      continue
    }
    if (ch === "'") {
      let j = i + 1
      while (j < formula.length) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            j += 2
            continue
          }
          break
        }
        j++
      }
      if (j >= formula.length || formula[j + 1] !== "!") {
        return { ok: false, message: "formula has an invalid quoted sheet reference" }
      }
      j += 2
      const ref = /^\$?[A-Za-z0-9_$]+(?::\$?[A-Za-z0-9_$]+)*/.exec(formula.slice(j))?.[0]
      if (!ref) return { ok: false, message: "formula sheet reference is missing a cell or range" }
      tokens.push({ kind: "operand", value: formula.slice(i, j + ref.length) })
      i = j + ref.length
      continue
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: ch })
      i++
      continue
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ch })
      i++
      continue
    }
    if (ch === "{") {
      tokens.push({ kind: "lbrace", value: ch })
      i++
      continue
    }
    if (ch === "}") {
      tokens.push({ kind: "rbrace", value: ch })
      i++
      continue
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ch })
      i++
      continue
    }
    if (ch === ";") {
      tokens.push({ kind: "semicolon", value: ch })
      i++
      continue
    }
    if (ch === "%") {
      tokens.push({ kind: "percent", value: ch })
      i++
      continue
    }
    if (ch === "+" || ch === "-") {
      tokens.push({ kind: "plusminus", value: ch })
      i++
      continue
    }
    const two = formula.slice(i, i + 2)
    if (two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ kind: "binop", value: two })
      i += 2
      continue
    }
    if (ch === "*" || ch === "/" || ch === "^" || ch === "&" || ch === "=" || ch === "<" || ch === ">" || ch === ":") {
      tokens.push({ kind: "binop", value: ch })
      i++
      continue
    }
    if (ch === "#") {
      const err = /^#[A-Z0-9/]+[!?]?/.exec(formula.slice(i))?.[0]
      if (!err) return { ok: false, message: `formula contains unexpected token near "${formula.slice(i, i + 8)}"` }
      tokens.push({
        kind: "operand",
        value: err,
        literal: /^#(?:N\/A|DIV\/0!|NULL!|VALUE!|REF!|NAME\?|NUM!)$/.test(err) ? "error" : undefined,
      })
      i += err.length
      continue
    }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(formula.slice(i))?.[0]
    if (num && !/^[A-Za-z_$]/.test(formula[i + num.length] ?? "")) {
      tokens.push({ kind: "operand", value: num, literal: "number" })
      i += num.length
      continue
    }
    const sheetRef = /^[A-Za-z_$][A-Za-z0-9_.$]*(?::[A-Za-z_$][A-Za-z0-9_.$]*)?!(?:\$?[A-Za-z0-9_$]+(?::\$?[A-Za-z0-9_$]+)*)/.exec(
      formula.slice(i),
    )?.[0]
    if (sheetRef) {
      tokens.push({ kind: "operand", value: sheetRef })
      i += sheetRef.length
      continue
    }
    const ident = /^[A-Za-z_$][A-Za-z0-9_.$]*/.exec(formula.slice(i))?.[0]
    if (ident) {
      let next = i + ident.length
      while (next < formula.length && /\s/.test(formula[next]!)) next++
      if (formula[next] === "(") {
        tokens.push({ kind: "call", value: ident })
      } else {
        tokens.push({ kind: "operand", value: ident, literal: /^(TRUE|FALSE)$/i.test(ident) ? "boolean" : undefined })
      }
      i += ident.length
      continue
    }
    return { ok: false, message: `formula contains unexpected character "${ch}"` }
  }
  return { ok: true, tokens }
}

function validateExcelExpressionSyntax(formula: string): string | undefined {
  const lexed = tokenizeExcelFormula(formula)
  if (!lexed.ok) return lexed.message
  const { tokens } = lexed
  let pos = 0

  function parseExpression(): string | undefined {
    const first = parseUnary()
    if (first) return first
    while (pos < tokens.length) {
      const next = tokens[pos]!
      if (next.kind === "binop" || next.kind === "plusminus") {
        pos++
        const rhs = parseUnary()
        if (rhs) return rhs
        continue
      }
      break
    }
    return undefined
  }

  function parseUnary(): string | undefined {
    while (pos < tokens.length && tokens[pos]!.kind === "plusminus") {
      pos++
    }
    const primary = parsePrimary()
    if (primary) return primary
    while (pos < tokens.length && tokens[pos]!.kind === "percent") {
      pos++
    }
    return undefined
  }

  function parsePrimary(): string | undefined {
    const token = tokens[pos]
    if (!token) return "formula is missing an operand"
    if (token.kind === "operand") {
      pos++
      return undefined
    }
    if (token.kind === "call") {
      pos++
      if (tokens[pos]?.kind !== "lparen") return `formula function "${token.value}" is missing "("`
      pos++
      if (tokens[pos]?.kind === "rparen") {
        pos++
        return undefined
      }
      while (true) {
        if (tokens[pos]?.kind === "comma") {
          pos++
          continue
        }
        if (tokens[pos]?.kind === "rparen") {
          pos++
          return undefined
        }
        const argErr = parseExpression()
        if (argErr) return argErr
        if (tokens[pos]?.kind === "comma") {
          pos++
          continue
        }
        if (tokens[pos]?.kind === "rparen") {
          pos++
          return undefined
        }
        return `formula function "${token.value}" has malformed arguments`
      }
    }
    if (token.kind === "lparen") {
      pos++
      const inner = parseExpression()
      if (inner) return inner
      if (tokens[pos]?.kind !== "rparen") return "formula has unbalanced parentheses"
      pos++
      return undefined
    }
    if (token.kind === "lbrace") {
      pos++
      let width: number | undefined
      let columns = 0
      for (;;) {
        const signed = tokens[pos]?.kind === "plusminus"
        if (signed) pos++
        const cell = tokens[pos++]
        if (!cell?.literal || (signed && cell.literal !== "number"))
          return "formula array constants require literal values"
        columns++
        const separator = tokens[pos++]?.kind
        if (separator === "comma") continue
        if (separator !== "semicolon" && separator !== "rbrace") return "formula array constants require literal values"
        width ??= columns
        if (columns !== width) return "formula array constant rows must have equal width"
        if (separator === "rbrace") return undefined
        columns = 0
      }
    }
    return `formula has unexpected operator or token "${token.value}"`
  }

  const err = parseExpression()
  if (err) return err
  if (pos < tokens.length) return `formula has unexpected trailing token "${tokens[pos]!.value}"`
  return undefined
}

/** Observe workbook spellings without applying the author allowlist to imported formulas. */
export function countStoredExcelFunctions(formula: string, counts: Map<string, number>) {
  scanExcelFormula(formula, (token, _offset, kind) => {
    if (kind === "text") return
    const key = token.toUpperCase()
    const entry = EXCEL_FUNCTION_NAMES.get(key)
    if (entry && key !== entry.name) counts.set(entry.stored, (counts.get(entry.stored) ?? 0) + 1)
  })
}

function scanExcelFormula(
  formula: string,
  visit: (token: string, offset: number, kind: "text" | "call") => string | void,
): string | undefined {
  // Match at the scanner's current position, outside strings and quoted sheet names.
  const call = /\b[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()/y
  let textStart = -1
  let inSingle = false
  let parenDepth = 0

  for (let i = 0; i < formula.length; i++) {
    const ch = formula[i]!
    if (textStart >= 0) {
      if (ch === '"') {
        if (formula[i + 1] === '"') {
          i++
          continue
        }
        visit(formula.slice(textStart, i + 1), textStart, "text")
        textStart = -1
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
      textStart = i
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === "(") parenDepth++
    else if (ch === ")") {
      parenDepth--
      if (parenDepth < 0) return "formula has an unmatched closing parenthesis"
    }
    call.lastIndex = i
    const token = call.exec(formula)?.[0]
    if (!token) continue
    const issue = visit(token, i, "call")
    if (issue) return issue
    i = call.lastIndex - 1
  }

  if (textStart >= 0) return "formula has an unterminated double-quoted string"
  if (inSingle) return "formula has an unterminated single-quoted sheet name"
  if (parenDepth !== 0) return "formula has unbalanced parentheses"
}
