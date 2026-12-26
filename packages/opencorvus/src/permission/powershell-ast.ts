/**
 * Zero-external-process PowerShell (`pwsh` / `powershell`) command lexer & AST
 * analyzer for `permission/shell-scope.ts` and `permission/policy-rules.ts`.
 *
 * Role model: OpenAI Codex `codex-rs/execpolicy` PowerShell command unwrapping.
 * Handles single/double-quoted strings, backtick escapes, `@'...'@` / `@"..."@`
 * here-strings, `#` and `<#...#>` comments, `;` / newline / `&&` / `||`
 * statement separators, `|` pipelines, `$env:VAR = ...` assignments, `&` / `.`
 * static call operators, parenthesized / `$(...)` sub-expressions, and file
 * redirections (`>`, `>>`, `2>`, `*>`, plus file-writing cmdlets).
 *
 * Conservatively returns `{ ok: false }` on syntax errors, unclosed quotes or
 * blocks, `Invoke-Expression` / `iex`, or dynamic variable call operators
 * (`& $cmd`, `. $script`) so permission evaluation degrades to `parse_mode: "raw"`
 * (`grant_pattern: null`, `projectGrantEligible: false`).
 */

export interface PowerShellRedirectNode {
  readonly operator: string
  readonly target: string
  readonly isFileWrite: boolean
}

export interface PowerShellInvocationNode {
  readonly executable: string
  readonly arguments: string[]
}

export type PowerShellAstResult =
  | {
      readonly ok: true
      readonly invocations: PowerShellInvocationNode[]
      readonly environmentNames: string[]
      readonly pipelineCount: number
      readonly redirects: PowerShellRedirectNode[]
      readonly hasFileWriteRedirect: boolean
      readonly hasDynamicSyntax: boolean
      readonly literalTokens: string[]
      readonly canonicalAst: unknown
    }
  | {
      readonly ok: false
      readonly reason: string
    }

type Token =
  | { kind: "word"; value: string; quoted: boolean }
  | { kind: "sep"; value: ";" | "\n" | "&&" | "||" }
  | { kind: "pipe" }
  | { kind: "redirect"; operator: string }
  | { kind: "subexpr"; source: string }

const DYNAMIC_EVAL_CMDLETS = new Set([
  "invoke-expression",
  "iex",
])

const FILE_WRITE_CMDLETS = new Set([
  "out-file",
  "set-content",
  "sc",
  "add-content",
  "ac",
  "tee-object",
  "tee",
  "export-csv",
  "export-clixml",
  "new-item",
  "ni",
])

const POWERSHELL_PATH_FLAGS = new Set(["-path", "-literalpath", "-filepath"])

function extractPowerShellWriteCmdletTarget(args: readonly string[]): string {
  for (let idx = 0; idx < args.length; idx += 1) {
    const token = args[idx]!
    const lower = token.toLowerCase()
    if (POWERSHELL_PATH_FLAGS.has(lower)) {
      return args[idx + 1] ?? ""
    }
    const colonIdx = lower.indexOf(":")
    if (colonIdx > 0 && POWERSHELL_PATH_FLAGS.has(lower.slice(0, colonIdx))) {
      return token.slice(colonIdx + 1)
    }
  }
  for (let idx = 0; idx < args.length; idx += 1) {
    const token = args[idx]!
    if (!token.startsWith("-")) return token
    // Skip flag value if followed by a non-flag argument for common value flags like `-Value`, `-Encoding`, `-InputObject`
    const lower = token.toLowerCase()
    if (
      lower === "-value" ||
      lower === "-encoding" ||
      lower === "-inputobject" ||
      lower === "-width" ||
      lower === "-itemtype" ||
      lower === "-type" ||
      lower === "-name"
    ) {
      idx += 1
    }
  }
  return args[0] ?? ""
}

function normalizeCmdletName(name: string): string {
  const base = name.replace(/^.*[\\/]/, "").toLowerCase()
  return base.replace(/\.(exe|cmd|bat|ps1)$/i, "")
}

function isStreamMergeOrNullTarget(target: string): boolean {
  const trimmed = target.trim().toLowerCase()
  if (!trimmed) return false
  if (trimmed === "$null" || trimmed === "nul" || trimmed === "/dev/null") return true
  return /^&[1-6]$/.test(trimmed)
}

function scanSubExpression(source: string, openParenIndex: number): { inner: string; nextIndex: number } | null {
  let depth = 1
  let i = openParenIndex + 1
  while (i < source.length && depth > 0) {
    const ch = source[i]!
    if (ch === "'") {
      i += 1
      while (i < source.length) {
        if (source[i] === "'") {
          if (source[i + 1] === "'") {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '"') {
      i += 1
      while (i < source.length) {
        if (source[i] === "`") {
          i += 2
          continue
        }
        if (source[i] === '"') {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === "<" && source[i + 1] === "#") {
      const end = source.indexOf("#>", i + 2)
      if (end === -1) return null
      i = end + 2
      continue
    }
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") i += 1
      continue
    }
    if (ch === "(") depth += 1
    else if (ch === ")") depth -= 1
    i += 1
  }
  if (depth !== 0) return null
  return {
    inner: source.slice(openParenIndex + 1, i - 1),
    nextIndex: i,
  }
}

function tokenizePowerShell(source: string): { ok: true; tokens: Token[]; subExpressions: string[] } | { ok: false; reason: string } {
  const tokens: Token[] = []
  const subExpressions: string[] = []
  let i = 0

  while (i < source.length) {
    const ch = source[i]!

    // Line continuation: backtick followed by CR/LF
    if (ch === "`" && (source[i + 1] === "\n" || (source[i + 1] === "\r" && source[i + 2] === "\n"))) {
      i += source[i + 1] === "\r" ? 3 : 2
      continue
    }

    // Horizontal whitespace
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1
      continue
    }

    // Newline statement separator
    if (ch === "\n") {
      tokens.push({ kind: "sep", value: "\n" })
      i += 1
      continue
    }

    // Block comment <# ... #>
    if (ch === "<" && source[i + 1] === "#") {
      const closeIdx = source.indexOf("#>", i + 2)
      if (closeIdx === -1) return { ok: false, reason: "Unclosed PowerShell block comment" }
      i = closeIdx + 2
      continue
    }

    // Single-line comment
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") i += 1
      continue
    }

    // Statement / chain / pipeline operators
    if (ch === ";") {
      tokens.push({ kind: "sep", value: ";" })
      i += 1
      continue
    }
    if (ch === "&" && source[i + 1] === "&") {
      tokens.push({ kind: "sep", value: "&&" })
      i += 2
      continue
    }
    if (ch === "|" && source[i + 1] === "|") {
      tokens.push({ kind: "sep", value: "||" })
      i += 2
      continue
    }
    if (ch === "|") {
      tokens.push({ kind: "pipe" })
      i += 1
      continue
    }

    // Script block `{ ... }` (e.g. `Where-Object { ... }`, `& { ... }`):
    // recursively inspect inner commands as subexpression!
    if (ch === "{") {
      let depth = 1
      let cursor = i + 1
      while (cursor < source.length && depth > 0) {
        const c = source[cursor]!
        if (c === "'") {
          cursor += 1
          while (cursor < source.length) {
            if (source[cursor] === "'") {
              if (source[cursor + 1] === "'") {
                cursor += 2
                continue
              }
              cursor += 1
              break
            }
            cursor += 1
          }
          continue
        }
        if (c === '"') {
          cursor += 1
          while (cursor < source.length) {
            if (source[cursor] === "`") {
              cursor += 2
              continue
            }
            if (source[cursor] === '"') {
              cursor += 1
              break
            }
            cursor += 1
          }
          continue
        }
        if (c === "{") depth += 1
        else if (c === "}") depth -= 1
        cursor += 1
      }
      if (depth !== 0) return { ok: false, reason: "Unclosed PowerShell script block" }
      const inner = source.slice(i + 1, cursor - 1)
      subExpressions.push(inner)
      tokens.push({ kind: "subexpr", source: inner })
      i = cursor
      continue
    }
    if (ch === "}") {
      return { ok: false, reason: "Unexpected closing brace in PowerShell command" }
    }

    // Parenthesized expression `(...)` or `$(...)` or `@(...)`
    if (ch === "(" || ((ch === "$" || ch === "@") && source[i + 1] === "(")) {
      const openIdx = ch === "(" ? i : i + 1
      const sub = scanSubExpression(source, openIdx)
      if (!sub) return { ok: false, reason: "Unclosed PowerShell parenthesized expression" }
      subExpressions.push(sub.inner)
      tokens.push({ kind: "subexpr", source: sub.inner })
      i = sub.nextIndex
      continue
    }
    if (ch === ")") {
      return { ok: false, reason: "Unexpected closing parenthesis in PowerShell command" }
    }

    // Here-strings: @'\n...\n'@ or @"\n...\n"@
    if (ch === "@" && (source[i + 1] === "'" || source[i + 1] === '"')) {
      const quote = source[i + 1]!
      let cursor = i + 2
      if (source[cursor] === "\r") cursor += 1
      if (source[cursor] !== "\n") {
        return { ok: false, reason: "PowerShell here-string header must end with a newline" }
      }
      cursor += 1
      const closePattern = quote === "'" ? "\n'@" : '\n"@'
      let bodyStart = cursor
      let foundEnd = -1
      let afterClose = -1
      // Check if very first line is `'@` or `"@`
      if (source.startsWith(`${quote}@`, cursor)) {
        foundEnd = cursor
        afterClose = cursor + 2
      } else {
        let searchFrom = cursor - 1
        while (searchFrom < source.length) {
          const idx = source.indexOf(closePattern, searchFrom)
          if (idx === -1) break
          const endPos = idx > 0 && source[idx - 1] === "\r" ? idx - 1 : idx
          foundEnd = endPos
          afterClose = idx + closePattern.length
          break
        }
      }
      if (foundEnd === -1) return { ok: false, reason: "Unclosed PowerShell here-string" }
      const rawBody = source.slice(bodyStart, foundEnd)
      if (quote === '"') {
        // Inspect expandable here-string for $(...) subexpressions
        for (let k = 0; k < rawBody.length; k += 1) {
          if (rawBody[k] === "`") {
            k += 1
            continue
          }
          if (rawBody[k] === "$" && rawBody[k + 1] === "(") {
            const sub = scanSubExpression(rawBody, k + 1)
            if (!sub) return { ok: false, reason: "Unclosed subexpression in PowerShell here-string" }
            subExpressions.push(sub.inner)
            k = sub.nextIndex - 1
          }
        }
      }
      tokens.push({ kind: "word", value: rawBody, quoted: true })
      i = afterClose
      continue
    }

    // Redirection operators: >>, >, 1>>, 1>, 2>>, 2>, *>>, *>, 2>&1, *>&1, etc.
    const redirectMatch = source.slice(i).match(/^([1-6*]?>>|[1-6*]?>)(&[1-6])?/)
    if (redirectMatch) {
      const op = redirectMatch[1]!
      const streamMerge = redirectMatch[2]
      tokens.push({ kind: "redirect", operator: op })
      if (streamMerge) {
        tokens.push({ kind: "word", value: streamMerge, quoted: false })
      }
      i += redirectMatch[0].length
      continue
    }

    // Disallow input redirect `<` (reserved in PowerShell and indicates syntax confusion)
    if (ch === "<") {
      return { ok: false, reason: "Reserved '<' operator in PowerShell" }
    }

    // Standalone call operator `&`
    if (ch === "&") {
      tokens.push({ kind: "word", value: "&", quoted: false })
      i += 1
      continue
    }

    // Word / quoted word accumulation (handles adjacent segments like `--foo="bar"`)
    let value = ""
    let quoted = false
    while (i < source.length) {
      const c = source[i]!
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === ";" ||
        c === "|" ||
        c === "&" ||
        c === "{" ||
        c === "}" ||
        c === "(" ||
        c === ")" ||
        c === ">" ||
        c === "<"
      ) {
        break
      }
      if (c === "#" && value.length === 0) break
      if ((c === "$" || c === "@") && source[i + 1] === "(") {
        const sub = scanSubExpression(source, i + 1)
        if (!sub) return { ok: false, reason: "Unclosed PowerShell subexpression" }
        subExpressions.push(sub.inner)
        value += `$(${sub.inner})`
        i = sub.nextIndex
        continue
      }
      if (/^[1-6*]$/.test(c) && value.length === 0 && source[i + 1] === ">") {
        break
      }
      if (c === "'") {
        quoted = true
        i += 1
        let closed = false
        while (i < source.length) {
          if (source[i] === "'") {
            if (source[i + 1] === "'") {
              value += "'"
              i += 2
              continue
            }
            i += 1
            closed = true
            break
          }
          value += source[i]!
          i += 1
        }
        if (!closed) return { ok: false, reason: "Unclosed PowerShell single-quoted string" }
        continue
      }
      if (c === '"') {
        quoted = true
        i += 1
        let closed = false
        while (i < source.length) {
          if (source[i] === "`") {
            if (i + 1 >= source.length) return { ok: false, reason: "Trailing escape in PowerShell string" }
            const esc = source[i + 1]!
            value += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc
            i += 2
            continue
          }
          if (source[i] === "$" && source[i + 1] === "(") {
            const sub = scanSubExpression(source, i + 1)
            if (!sub) return { ok: false, reason: "Unclosed PowerShell string subexpression" }
            subExpressions.push(sub.inner)
            value += `$(${sub.inner})`
            i = sub.nextIndex
            continue
          }
          if (source[i] === '"') {
            i += 1
            closed = true
            break
          }
          value += source[i]!
          i += 1
        }
        if (!closed) return { ok: false, reason: "Unclosed PowerShell double-quoted string" }
        continue
      }
      if (c === "`") {
        if (i + 1 >= source.length) return { ok: false, reason: "Trailing backtick escape in PowerShell command" }
        if (source[i + 1] === "\n" || (source[i + 1] === "\r" && source[i + 2] === "\n")) {
          break
        }
        const esc = source[i + 1]!
        value += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc
        i += 2
        continue
      }
      value += c
      i += 1
    }

    tokens.push({ kind: "word", value, quoted })
  }

  return { ok: true, tokens, subExpressions }
}

export function parsePowerShellCommandAst(command: string, depth = 0): PowerShellAstResult {
  if (depth > 8) {
    return { ok: false, reason: "PowerShell AST recursion depth exceeded" }
  }
  const lexed = tokenizePowerShell(command)
  if (!lexed.ok) return lexed

  let hasDynamicSyntax = lexed.subExpressions.length > 0
  const invocations: PowerShellInvocationNode[] = []
  const environmentNameSet = new Set<string>()
  const redirects: PowerShellRedirectNode[] = []
  const literalTokens: string[] = []
  let pipelineCount = 0

  for (const tok of lexed.tokens) {
    if (tok.kind === "word" && tok.value) {
      literalTokens.push(tok.value)
    }
  }

  // Split tokens into statements by `;`, `\n`, `&&`, `||`
  const statements: Token[][] = []
  let currentStmt: Token[] = []
  for (const tok of lexed.tokens) {
    if (tok.kind === "sep") {
      if (currentStmt.length > 0) {
        statements.push(currentStmt)
        currentStmt = []
      }
      continue
    }
    currentStmt.push(tok)
  }
  if (currentStmt.length > 0) statements.push(currentStmt)

  const canonicalStatements: unknown[] = []

  for (const stmt of statements) {
    // Split statement into pipeline stages by `|`
    const stages: Token[][] = []
    let currentStage: Token[] = []
    for (const tok of stmt) {
      if (tok.kind === "pipe") {
        if (currentStage.length === 0) {
          return { ok: false, reason: "Empty pipeline stage in PowerShell command" }
        }
        stages.push(currentStage)
        currentStage = []
        continue
      }
      currentStage.push(tok)
    }
    if (stages.length > 0 && currentStage.length === 0) {
      return { ok: false, reason: "Trailing pipe in PowerShell command" }
    }
    if (currentStage.length > 0) stages.push(currentStage)
    if (stages.length > 1) {
      pipelineCount += 1
    }

    const canonicalStages: unknown[] = []

    for (const stage of stages) {
      // Extract redirections from stage first
      const words: Array<{ kind: "word"; value: string; quoted: boolean } | { kind: "subexpr"; source: string }> = []
      for (let idx = 0; idx < stage.length; idx += 1) {
        const item = stage[idx]!
        if (item.kind === "redirect") {
          const targetTok = stage[idx + 1]
          if (!targetTok || targetTok.kind !== "word") {
            return { ok: false, reason: `Missing redirect target after '${item.operator}'` }
          }
          const isFileWrite = !isStreamMergeOrNullTarget(targetTok.value)
          redirects.push({
            operator: item.operator,
            target: targetTok.value,
            isFileWrite,
          })
          idx += 1
          continue
        }
        if (item.kind === "word" || item.kind === "subexpr") {
          words.push(item)
        }
      }

      if (words.length === 0) continue

      // Check leading `$env:VAR = ...` or `$var = ...` assignment
      let cursor = 0
      while (cursor < words.length) {
        const first = words[cursor]!
        if (first.kind !== "word" || first.quoted) break

        // Inline `$env:FOO=bar`
        const inlineEnv = first.value.match(/^\$env:([A-Za-z_][A-Za-z0-9_]*)=(.*)$/i)
        if (inlineEnv) {
          environmentNameSet.add(inlineEnv[1]!)
          cursor += 1
          continue
        }

        // Separate `$env:FOO = bar`
        const splitEnv = first.value.match(/^\$env:([A-Za-z_][A-Za-z0-9_]*)$/i)
        if (splitEnv && words[cursor + 1]?.kind === "word" && (words[cursor + 1] as { value: string }).value === "=") {
          environmentNameSet.add(splitEnv[1]!)
          cursor += 3
          continue
        }
        if (
          splitEnv &&
          words[cursor + 1]?.kind === "word" &&
          (words[cursor + 1] as { value: string }).value.startsWith("=")
        ) {
          environmentNameSet.add(splitEnv[1]!)
          cursor += 2
          continue
        }

        // Local variable assignment `$var = cmd ...`: advance to RHS command if present
        const localVar = first.value.match(/^\$[A-Za-z_][A-Za-z0-9_:]*$/)
        if (localVar && words[cursor + 1]?.kind === "word" && (words[cursor + 1] as { value: string }).value === "=") {
          cursor += 2
          break
        }
        const inlineLocalVar = first.value.match(/^\$[A-Za-z_][A-Za-z0-9_:]*=(.+)$/)
        if (inlineLocalVar) {
          cursor += 1
          break
        }
        break
      }

      if (cursor > 0) hasDynamicSyntax = true
      const remaining = words.slice(cursor)
      if (remaining.length === 0) {
        canonicalStages.push(["assignment"])
        continue
      }

      // If stage is solely a parenthesized/script-block subexpression, its inner invocations are handled recursively
      if (remaining.length === 1 && remaining[0]!.kind === "subexpr") {
        canonicalStages.push(["subexpr", remaining[0]!.source])
        continue
      }

      // Handle `&` or `.` call operator
      let cmdTokens = remaining
      if (
        cmdTokens[0]?.kind === "word" &&
        !cmdTokens[0].quoted &&
        (cmdTokens[0].value === "&" || cmdTokens[0].value === ".")
      ) {
        if (cmdTokens.length < 2) {
          return { ok: false, reason: "Call operator missing target executable" }
        }
        const target = cmdTokens[1]!
        if (
          target.kind === "subexpr" ||
          (!target.quoted && target.value.startsWith("$")) ||
          (target.quoted && /^\$[A-Za-z_{]/.test(target.value))
        ) {
          return { ok: false, reason: "Dynamic call operator target requires raw permission scope" }
        }
        hasDynamicSyntax = true
        cmdTokens = cmdTokens.slice(1)
      }

      const head = cmdTokens[0]!
      if (head.kind !== "word") {
        canonicalStages.push(["expr"])
        continue
      }
      // Bare variable expression `$foo` or `$foo.Bar()` without call operator:
      // reject `.Invoke(...)` / dynamic invocation, allow pure variable value reads
      if (!head.quoted && head.value.startsWith("$")) {
        if (/\.\s*(invoke|invokecommand|invokescript)\b/i.test(head.value) || cmdTokens.length > 1) {
          return { ok: false, reason: "Dynamic PowerShell member/expression invocation" }
        }
        hasDynamicSyntax = true
        canonicalStages.push(["var", head.value])
        continue
      }
      // Static `[Type]::Method(...)` .NET invocation cannot safely receive a `shell_prefix` grant
      if (!head.quoted && head.value.startsWith("[")) {
        return { ok: false, reason: "PowerShell .NET static type invocation requires raw permission scope" }
      }

      const executable = head.value
      const normalizedExe = normalizeCmdletName(executable)
      if (DYNAMIC_EVAL_CMDLETS.has(normalizedExe)) {
        return { ok: false, reason: `Dynamic evaluation cmdlet '${executable}' requires raw permission scope` }
      }

      const args = cmdTokens.slice(1).map((item) => (item.kind === "word" ? item.value : `(${item.source})`))
      invocations.push({ executable, arguments: args })

      if (FILE_WRITE_CMDLETS.has(normalizedExe)) {
        redirects.push({
          operator: `cmdlet:${normalizedExe}`,
          target: extractPowerShellWriteCmdletTarget(args),
          isFileWrite: true,
        })
      }

      canonicalStages.push(["cmd", executable, args])
    }

    canonicalStatements.push(stages.length > 1 ? ["pipeline", canonicalStages] : canonicalStages)
  }

  // Recursively analyze all nested `(...)`, `$(...)`, `{...}` subexpressions
  for (const subSource of lexed.subExpressions) {
    if (!subSource.trim()) continue
    const subAst = parsePowerShellCommandAst(subSource, depth + 1)
    if (!subAst.ok) return subAst
    invocations.push(...subAst.invocations)
    for (const envName of subAst.environmentNames) environmentNameSet.add(envName)
    pipelineCount += subAst.pipelineCount
    redirects.push(...subAst.redirects)
    literalTokens.push(...subAst.literalTokens)
  }

  const hasFileWriteRedirect = redirects.some((r) => r.isFileWrite)
  return {
    ok: true,
    invocations,
    environmentNames: [...environmentNameSet].sort(),
    pipelineCount,
    redirects,
    hasFileWriteRedirect,
    hasDynamicSyntax,
    literalTokens,
    canonicalAst: ["powershell_program", canonicalStatements],
  }
}
