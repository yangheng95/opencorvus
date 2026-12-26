#!/usr/bin/env bun
/**
 * Repo-wide in-tree secret scan.
 *
 * Scans ONLY git-tracked files (so .gitignored .env / .secrets are
 * excluded). Fails the build if any common API-key / credential
 * pattern is found in source. Designed to run in pre-push so a
 * credential-shaped content is caught before it reaches remote history.
 *
 * Why a fresh script and not an extension to audit-bundle.ts:
 *   - audit-bundle.ts targets PRODUCTION BUNDLES (dist/extension.cjs,
 *     media/ui), not git-tracked sources.
 *   - This scan covers pushed tips, changed file snapshots in every newly
 *     pushed commit, and the git index, independent of package build status.
 *
 * Allow-list: tests intentionally embed fake-looking secrets to
 *   exercise the scanner. Lines containing `secret-scan: ignore`
 *   anywhere on the same line are skipped. Use sparingly.
 */

import { once } from "node:events"
import { spawn, spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

interface SecretPattern {
  id: string
  /** Human description shown on hit. */
  description: string
  /** Only the path, line and pattern identity are reported. */
  pattern: RegExp
  /** A minimum-length match is conclusive without inspecting the next character. */
  prefixSufficient?: boolean
  /** Retain open, unbounded token segments across windows, up to this many components. */
  openToken?: { prefix: RegExp; separator: RegExp; components: number }
}

/**
 * Patterns chosen for low false-positive on a typical TS/JS repo:
 *
 *  - `sk-` is a common model-provider secret prefix; require
 *    ≥20 alnum follow chars to avoid `sk-abc` test fixtures.
 *  - `ghp_` / `gho_` / `ghs_` are GitHub PAT prefixes; ≥30 chars.
 *  - `AKIA[A-Z0-9]{16}` matches AWS access key (fixed length 20).
 *  - `AIza[A-Za-z0-9_-]{35}` matches Google API key (length 39).
 *  - `xoxb-`/`xoxp-` Slack bot/user tokens.
 *  - `eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}` JWT shape (catches
 *    embedded user JWTs / opaque service tokens).
 */
export const SECRET_PATTERNS: ReadonlyArray<SecretPattern> = [
  { id: "provider-key", prefixSufficient: true, description: "Model-provider key (sk-...)", pattern: /sk-[A-Za-z0-9]{20,}/ },
  { id: "github-pat", prefixSufficient: true, description: "GitHub personal access token", pattern: /gh[pos]_[A-Za-z0-9]{30,}/ },
  { id: "aws-akid", description: "AWS access key id", pattern: /\bAKIA[A-Z0-9]{16}\b/ },
  { id: "google-api", description: "Google API key", pattern: /\bAIza[A-Za-z0-9_\-]{35,}\b/ },
  {
    id: "slack-token",
    description: "Slack bot/user token",
    pattern: /\bxox[bp]-[A-Za-z0-9-]{20,}\b/,
    openToken: { prefix: /\bxox[bp]-/, separator: /[^A-Za-z0-9-]/, components: 1 },
  },
  {
    id: "jwt",
    description: "Embedded JWT",
    openToken: { prefix: /\beyJ/, separator: /[^A-Za-z0-9_.-]/, components: 3 },
    pattern: /\beyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{10,}\b/,
  },
]

const IGNORE_DIRECTIVE = "secret-scan: ignore"
const CHUNK_BYTES = 64 * 1024
const OVERLAP = 4096
const GITLINK_MODE = 0o160000
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".yml",
  ".yaml",
  ".toml",
  ".html",
  ".css",
  ".sh",
  ".rs",
])
const TEXT_COMPOUND_SUFFIXES = [".env.example"]

export interface GitIndexEntry {
  file: string
  objectId: string
  size: number
  mode: number
  stage: number
}

export interface SecretHit {
  file: string
  lineNumber: number
  patternId: string
  description: string
}

export interface PrePushUpdate {
  localRef: string
  localObjectId: string
  remoteRef: string
  remoteObjectId: string
}

export interface ScanOptions {
  repoRoot: string
  /** Override the file list for fixture tests. Production scans git object snapshots. */
  files?: string[]
  /** Exact four-field Git hook updates. Without hook input, scan HEAD and the index. */
  pushUpdates?: PrePushUpdate[]
  /** Git's target remote name or URL, required for a pre-push publication boundary. */
  targetRemote?: string
  /** Override the pattern set (used by tests). */
  patterns?: ReadonlyArray<SecretPattern>
}

export function listTrackedEntries(repoRoot: string): GitIndexEntry[] {
  const result = spawnSync("git", ["-C", repoRoot, "ls-files", "--stage", "--full-name", "-z"], {
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.toString("utf8").trim()}`)
  const entries: GitIndexEntry[] = []
  for (const record of result.stdout.toString("utf8").split("\0")) {
    if (!record) continue
    const tab = record.indexOf("\t")
    const fields = record.slice(0, tab).split(" ")
    if (
      tab < 0 ||
      fields.length !== 3 ||
      !/^[0-7]{6}$/.test(fields[0]!) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(fields[1]!) ||
      !/^[0-3]$/.test(fields[2]!) ||
      tab === record.length - 1
    ) {
      throw new Error(`invalid git ls-files record: ${record}`)
    }
    const stage = Number(fields[2])
    if (stage !== 0) continue
    entries.push({
      file: record.slice(tab + 1),
      objectId: fields[1]!,
      size: 0,
      mode: Number.parseInt(fields[0]!, 8),
      stage,
    })
  }
  const objectIds = [...new Set(entries.filter((entry) => entry.mode !== GITLINK_MODE).map((entry) => entry.objectId))]
  const sizes = objectIds.length ? readGitObjectSizes(repoRoot, objectIds) : new Map<string, number>()
  return entries.map((entry) => ({ ...entry, size: entry.mode === GITLINK_MODE ? 0 : sizes.get(entry.objectId)! }))
}

export function parseGitTreeEntries(data: Buffer): GitIndexEntry[] {
  const entries: GitIndexEntry[] = []
  for (const record of data.toString("utf8").split("\0")) {
    if (!record) continue
    const tab = record.indexOf("\t")
    if (tab < 0) throw new Error(`git tree record is missing path separator: ${record}`)
    const header = record.slice(0, tab)
    const file = record.slice(tab + 1)
    const parts = header.split(/\s+/)
    if (parts.length !== 4) throw new Error(`git tree record has invalid metadata: ${header}`)
    const [modeText, type, objectId, sizeText] = parts as [string, string, string, string]
    if (type === "commit") {
      entries.push({ file, objectId, size: 0, mode: GITLINK_MODE, stage: 0 })
      continue
    }
    if (type !== "blob") continue
    const size = Number(sizeText)
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`git tree blob ${objectId} has invalid size: ${sizeText}`)
    }
    entries.push({ file, objectId, size, mode: Number.parseInt(modeText, 8), stage: 0 })
  }
  return entries
}

function listTreeEntries(repoRoot: string, ref: string): GitIndexEntry[] {
  const result = spawnSync("git", ["-C", repoRoot, "ls-tree", "-r", "-z", "-l", ref], {
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const stderr = result.stderr.toString("utf8").trim()
    throw new Error(`git ls-tree failed for ${ref}: ${stderr}`)
  }
  return parseGitTreeEntries(result.stdout)
}

function resolveHeadRef(repoRoot: string): string | undefined {
  const result = spawnSync("git", ["-C", repoRoot, "rev-parse", "--verify", "HEAD"], { encoding: "utf8" })
  if (result.error) throw result.error
  if (result.status !== 0) return undefined
  return result.stdout.trim()
}

function scanTips(repoRoot: string, updates: PrePushUpdate[] | undefined): string[] {
  if (updates)
    return [
      ...new Set(updates.filter((update) => !/^0+$/.test(update.localObjectId)).map((update) => update.localObjectId)),
    ]
  const head = resolveHeadRef(repoRoot)
  return head ? [head] : []
}

export function parsePrePushUpdates(input: string): PrePushUpdate[] {
  const updates: PrePushUpdate[] = []
  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const fields = trimmed.split(/\s+/)
    if (
      fields.length !== 4 ||
      ![fields[1], fields[3]].every((value) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value!))
    ) {
      throw new Error(`invalid pre-push ref line: ${line}`)
    }
    const [localRef, localObjectId, remoteRef, remoteObjectId] = fields as [string, string, string, string]
    updates.push({ localRef, localObjectId, remoteRef, remoteObjectId })
  }
  return updates
}

function publishedRemoteCommits(repoRoot: string, targetRemote: string | undefined): string[] {
  if (!targetRemote?.trim()) throw new Error("Pre-push secret scan requires the target remote")
  const remote = spawnSync("git", ["-C", repoRoot, "ls-remote", "--", targetRemote], {
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  if (remote.error) throw remote.error
  if (remote.status !== 0)
    throw new Error(`Secret scan remote inventory unavailable: ${remote.stderr.toString("utf8").trim()}`)
  const objectIds = [
    ...new Set(
      remote.stdout
        .toString("utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const match = /^([a-f0-9]{40}|[a-f0-9]{64})\s+\S+$/.exec(line)
          if (!match) throw new Error("Secret scan remote inventory returned invalid ref metadata")
          return match[1]!
        }),
    ),
  ]
  if (objectIds.length === 0) return []
  // Unknown objects cannot prove a local ancestry boundary. Never fetch unrelated remote history here.
  const metadata = spawnSync("git", ["-C", repoRoot, "cat-file", "--batch-check=%(objectname) %(objecttype)"], {
    input: objectIds.join("\n") + "\n",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  if (metadata.error) throw metadata.error
  if (metadata.status !== 0) throw new Error("Secret scan remote commit metadata could not be read")
  const rows = metadata.stdout.toString("utf8").trim().split(/\r?\n/)
  if (rows.length !== objectIds.length) throw new Error("Secret scan remote commit metadata is incomplete")
  return rows.flatMap((row, index) => {
    const [objectId, type] = row.split(" ")
    if (objectId !== objectIds[index] || !type) throw new Error("Secret scan remote commit identity mismatch")
    return type === "commit" ? [objectId!] : []
  })
}

function listPushedChanges(repoRoot: string, updates: PrePushUpdate[], targetRemote?: string): GitIndexEntry[] {
  const tips = [
    ...new Set(updates.filter((update) => !/^0+$/.test(update.localObjectId)).map((update) => update.localObjectId)),
  ]
  if (tips.length === 0) return []
  const published = new Set([
    ...publishedRemoteCommits(repoRoot, targetRemote),
    ...updates.filter((update) => !/^0+$/.test(update.remoteObjectId)).map((update) => update.remoteObjectId),
  ])
  const revisions = [...tips, ...[...published].map((objectId) => `^${objectId}`)]
  const commits = new Set<string>()
  {
    const result = spawnSync("git", ["-C", repoRoot, "rev-list", "--reverse", ...revisions, "--"], {
      maxBuffer: 64 * 1024 * 1024,
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`git rev-list failed: ${result.stderr.toString("utf8").trim()}`)
    for (const commit of result.stdout.toString("utf8").split(/\r?\n/)) if (commit) commits.add(commit)
  }
  if (commits.size === 0) return []
  const result = spawnSync(
    "git",
    [
      "-C",
      repoRoot,
      "diff-tree",
      "--stdin",
      "--root",
      "-r",
      "-m",
      "--no-renames",
      "--raw",
      "--no-abbrev",
      "--no-commit-id",
      "-z",
    ],
    { input: [...commits].join("\n") + "\n", maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git diff-tree failed: ${result.stderr.toString("utf8").trim()}`)
  const records = result.stdout.toString("utf8").split("\0")
  const entries: GitIndexEntry[] = []
  for (let index = 0; index < records.length; index++) {
    const header = records[index]!
    if (!header) continue
    const fields = header.split(" ")
    const file = records[++index]
    if (fields.length !== 5 || !/^:[0-7]{6}$/.test(fields[0]!) || !file) {
      throw new Error(`invalid git diff-tree record: ${header}`)
    }
    const mode = Number.parseInt(fields[1]!, 8)
    if (mode === 0) continue
    entries.push({ file, objectId: fields[3]!, size: 0, mode, stage: 0 })
  }
  return entries
}

function shouldScan(rel: string): boolean {
  const normalized = rel.toLowerCase()
  if (TEXT_COMPOUND_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true
  const ext = path.extname(rel).toLowerCase()
  // No extension is fine (e.g. Dockerfile, LICENSE) — scan as text.
  if (!ext) return true
  return TEXT_EXTENSIONS.has(ext)
}

function readGitObjectSizes(repoRoot: string, objectIds: string[]): Map<string, number> {
  const input = Buffer.from(objectIds.join("\n") + "\n")
  const result = spawnSync(
    "git",
    ["-C", repoRoot, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    {
      input,
      maxBuffer: Math.max(objectIds.length * 256, 1024 * 1024),
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    const stderr = result.stderr.toString("utf8").trim()
    throw new Error(`git cat-file --batch-check failed: ${stderr}`)
  }
  const sizes = new Map<string, number>()
  for (const line of result.stdout.toString("utf8").trim().split(/\r?\n/)) {
    if (!line) continue
    const [objectId, type, sizeText] = line.split(" ") as [string, string, string]
    if (type === "missing") throw new Error(`git blob ${objectId} is missing`)
    if (type !== "blob") throw new Error(`git object ${objectId} is not a blob: ${line}`)
    const size = Number(sizeText)
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`git blob ${objectId} has invalid size: ${sizeText}`)
    sizes.set(objectId, size)
  }
  if (sizes.size !== objectIds.length) throw new Error("git cat-file --batch-check returned an incomplete object list")
  return sizes
}

export interface ScanReport {
  hits: SecretHit[]
  coverage: { files: number; objects: number; excluded: number }
}

// Only the length threshold and the final word boundary of each unbounded
// segment affect future matching. Retain the first possible start in each
// component: every later start there has the same suffix and fewer characters.
function openTokenPrefixes(text: string, rule: NonNullable<SecretPattern["openToken"]>): string[] {
  const parts = text.split(rule.separator).at(-1)!.split(".").slice(-rule.components)
  const candidates: string[] = []
  for (const [index, part] of parts.entries()) {
    const start = part.search(rule.prefix)
    if (start < 0) continue
    const segments = [part.slice(start), ...parts.slice(index + 1)]
    candidates.push(segments.map(token => token.length > 64 ? token.slice(0, 63) + token.slice(-1) : token).join("."))
  }
  return candidates
}

// Delay reporting until the logical line ends: an ignore directive may follow a
// match in another chunk. Keep only bounded overlap, never the matched secret.
class TextScanner {
  private decoder = new TextDecoder()
  private line = 1
  private tail = ""
  private ignored = false
  private matched = new Set<SecretPattern>()
  private open = new Map<SecretPattern, string[]>()

  constructor(
    private file: string,
    private patterns: readonly SecretPattern[],
    private hits: SecretHit[],
  ) {}

  write(bytes: Uint8Array) {
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      const text = this.decoder.decode(bytes.subarray(offset, offset + CHUNK_BYTES), { stream: true })
      let start = 0
      for (;;) {
        const end = text.indexOf("\n", start)
        if (end === -1) break
        this.segment(text.slice(start, end), true)
        start = end + 1
      }
      if (start < text.length) this.segment(text.slice(start), false)
    }
  }

  finish() {
    this.segment(this.decoder.decode(), true)
  }

  private segment(part: string, complete: boolean) {
    const text = this.tail + part
    this.ignored ||= text.includes(IGNORE_DIRECTIVE)
    if (!this.ignored) {
      for (const pattern of this.patterns) {
        if (this.matched.has(pattern)) continue
        const previous = this.open.get(pattern)
        if (!previous && complete) {
          pattern.pattern.lastIndex = 0
          if (pattern.pattern.test(text)) this.matched.add(pattern)
          continue
        }
        const windows = previous ? [...previous.map(prefix => prefix + part), text] : [text]
        for (const window of windows) {
          pattern.pattern.lastIndex = 0
          const match = pattern.pattern.exec(window)
          if (match && (complete || pattern.prefixSufficient || match.index + match[0].length < window.length)) {
            this.matched.add(pattern)
            break
          }
        }
        const rule = pattern.openToken
        if (!complete && rule && !this.matched.has(pattern) && (previous || text.length > OVERLAP)) {
          const open = windows.flatMap(window => openTokenPrefixes(window, rule))
          // One longest candidate per remaining component count is sufficient.
          const longest = new Map<number, string>()
          for (const prefix of open) {
            const count = prefix.split(".").length
            if (prefix.length > (longest.get(count)?.length ?? 0)) longest.set(count, prefix)
          }
          if (longest.size) this.open.set(pattern, [...longest.values()])
          else this.open.delete(pattern)
        }
      }
    }
    if (!complete) {
      // Preserve left word-boundary context if overlap begins inside a token.
      this.tail = text.length > OVERLAP
        ? (/\w/.test(text.at(-OVERLAP - 1)!) ? "_" : " ") + text.slice(-OVERLAP)
        : text
      return
    }
    if (!this.ignored) {
      for (const { id, description } of this.matched) {
        this.hits.push({ file: this.file, lineNumber: this.line, patternId: id, description })
      }
    }
    this.tail = ""
    this.ignored = false
    this.matched.clear()
    this.open.clear()
    this.line++
  }
}

// cat-file --batch frames each blob with its actual size followed by one LF.
// Consume the body incrementally even when a stream chunk spans several blobs.
async function scanBlobs(repo: string, entries: GitIndexEntry[], patterns: readonly SecretPattern[], hits: SecretHit[]) {
  if (!entries.length) return
  const git = spawn("git", ["-C", repo, "cat-file", "--batch"], {
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  })
  const done = once(git, "close")
  const written = once(git.stdin, "finish")
  git.stdin.end(entries.map(entry => entry.objectId + "\n").join(""))
  async function consume() {
    let index = 0
    let header = ""
    let remaining = 0
    let scanner: TextScanner | undefined
    for await (const chunk of git.stdout) {
      const bytes: Buffer = chunk
      let offset = 0
      while (offset < bytes.length) {
        if (!scanner) {
          const end = bytes.indexOf(10, offset)
          header += bytes.toString("ascii", offset, end < 0 ? bytes.length : end)
          if (header.length > 128) throw new Error("Invalid git blob header")
          if (end < 0) break
          const entry = entries[index]
          const [id, type, length] = header.split(" ")
          remaining = Number(length)
          if (!entry || id !== entry.objectId || type !== "blob" || !Number.isSafeInteger(remaining) || remaining < 0)
            throw new Error("Invalid git blob frame at snapshot " + index)
          scanner = new TextScanner(entry.file, patterns, hits)
          header = ""
          offset = end + 1
        }
        const size = Math.min(remaining, bytes.length - offset)
        scanner.write(bytes.subarray(offset, offset + size))
        offset += size
        remaining -= size
        if (!remaining && offset < bytes.length) {
          if (bytes[offset++] !== 10) throw new Error("Invalid git blob terminator")
          scanner.finish()
          scanner = undefined
          index++
        }
      }
    }
    if (index !== entries.length || header) throw new Error("Incomplete git blob stream")
  }
  const [[status]] = await Promise.all([done, written, consume()])
  if (status !== 0) throw new Error("git cat-file --batch failed")
}

export async function scan(opts: ScanOptions): Promise<ScanReport> {
  const patterns = opts.patterns ?? SECRET_PATTERNS
  const hits: SecretHit[] = []
  const coverage = { files: 0, objects: 0, excluded: 0 }
  if (opts.files) {
    for (const file of new Set(opts.files)) {
      if (!shouldScan(file)) {
        coverage.excluded++
        continue
      }
      const scanner = new TextScanner(file, patterns, hits)
      for await (const bytes of fs.createReadStream(path.join(opts.repoRoot, file), { highWaterMark: CHUNK_BYTES })) {
        scanner.write(bytes)
      }
      scanner.finish()
      coverage.files++
    }
  } else {
    const tips = scanTips(opts.repoRoot, opts.pushUpdates).flatMap(ref => listTreeEntries(opts.repoRoot, ref))
    const pushed = opts.pushUpdates ? listPushedChanges(opts.repoRoot, opts.pushUpdates, opts.targetRemote) : []
    const seen = new Set<string>()
    const entries: GitIndexEntry[] = []
    for (const entry of [...tips, ...listTrackedEntries(opts.repoRoot), ...pushed]) {
      const key = entry.file + "\0" + entry.objectId
      if (seen.has(key)) continue
      seen.add(key)
      if (entry.mode === GITLINK_MODE || !shouldScan(entry.file)) coverage.excluded++
      else entries.push(entry)
    }
    await scanBlobs(opts.repoRoot, entries, patterns, hits)
    coverage.files = new Set(entries.map(entry => entry.file)).size
    coverage.objects = entries.length
  }
  return { hits, coverage }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  let prePush = false
  let targetRemote: string | undefined
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--pre-push-stdin" && !prePush) prePush = true
    else if (args[index] === "--remote" && args[index + 1]?.trim() && !targetRemote) targetRemote = args[++index]
    else {
      console.error("usage: bun run script/secret-scan.ts [--pre-push-stdin --remote <target>]")
      process.exit(2)
    }
  }
  // `new URL(import.meta.url).pathname` returns `/C:/...` on Windows
  // — leading slash poisons `path.resolve`. `fileURLToPath` is the
  // canonical conversion that handles both POSIX and Windows.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, "..")
  const pushUpdates = prePush ? parsePrePushUpdates(fs.readFileSync(0, "utf8")) : undefined
  console.log(
    pushUpdates
      ? "[secret-scan] Checking pushed file snapshots and the index"
      : "[secret-scan] Checking HEAD and index file snapshots",
  )
  const { hits, coverage } = await scan({ repoRoot, pushUpdates, targetRemote })
  console.log(`[secret-scan] scanned files=${coverage.files} path/blob objects=${coverage.objects} excluded=${coverage.excluded}`)
  if (hits.length === 0) {
    console.log(`[secret-scan] OK — 0 hits in scanned snapshots`)
    process.exit(0)
  }
  console.error(`[secret-scan] FAIL — ${hits.length} hit(s):`)
  for (const h of hits) {
    console.error(`  ${h.file}:${h.lineNumber}  [${h.patternId}] ${h.description}`)
  }
  console.error(
    `\nIf the match is a deliberate test fixture, append \`// ${IGNORE_DIRECTIVE}\` to the line.\n` +
      `Revoke any real credential, then remove it from every commit to be pushed and from the index.\n` +
      `If it was published earlier, coordinate history cleanup with the maintainers.`,
  )
  process.exit(1)
}
