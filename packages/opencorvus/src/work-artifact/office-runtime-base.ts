import { readZipEntryBounded } from "@/util/bounded-zip"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { requireTask } from "@/engine/store"
import { sessionBelongsToTask, type SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { Process } from "@/util/process"
import { NamedError } from "@opencorvus-ai/util/error"
import { isCompiledBinaryRuntime } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import { OFFICE_PROFILE_LIMITS, WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { parser as xmlParser } from "sax"
import { countStoredExcelFunctions } from "./office-formula-safety"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import z from "zod"
import {
  officeCliRuntimeIdentity,
  officeCliRuntime,
  parseWorkArtifactRuntimeLock,
  WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH,
  type WorkArtifactRuntimeLock,
} from "./runtime/runtime-lock"
import { verifyWorkArtifactTargetPackageManifest } from "./runtime/package-manifest"
import { resolveWorkArtifactRuntimeLocation } from "./runtime/location"

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_ZIP_ENTRIES = 2_000
const MAX_UNCOMPRESSED_BYTES = 120 * 1024 * 1024
const MAX_XML_PART_BYTES = 8 * 1024 * 1024
export const OFFICECLI_INACTIVITY_TIMEOUT_MS = 45_000
export const WORK_ARTIFACT_VALIDATION_RECEIPT_MIME = "application/vnd.opencorvus.work-artifact-validation-receipt+json"
export function requireOperationBudget(deadline: number, wallClockMs: number, abort?: AbortSignal): number {
  if (abort?.aborted) throw new Error("Work Artifact operation was cancelled")
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) throw new Error(`Work Artifact operation exceeded ${wallClockMs}ms`)
  return remaining
}

export function officeOperationSignal(abort: AbortSignal, deadline: number, budget: number) {
  abort.throwIfAborted()
  return AbortSignal.any([abort, AbortSignal.timeout(requireOperationBudget(deadline, budget, abort))])
}

export async function readBoundedFile(filename: string, maxBytes: number, label: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted()
  const info = await fs.stat(filename)
  if (!info.isFile()) throw new Error(`${label} is not a regular file`)
  if (info.size > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`)
  const bytes = await fs.readFile(filename, { signal })
  if (bytes.byteLength > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`)
  return bytes
}
const MAX_IMAGE_DIMENSION = 10_000
const MAX_IMAGE_PIXELS = 40_000_000
const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
let windowsUserSid: Promise<string> | undefined

function windowsSystemExecutable(name: "whoami.exe" | "icacls.exe"): string {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
  if (!systemRoot) throw new Error(`Windows ${name} requires the SystemRoot runtime fact`)
  return path.join(systemRoot, "System32", name)
}

async function currentWindowsUserSid(): Promise<string> {
  if (!windowsUserSid) {
    windowsUserSid = Process.runHost([windowsSystemExecutable("whoami.exe"), "/user", "/fo", "csv", "/nh"], {
      timeoutMs: 10_000,
    }).then((result) => {
      const sid = result.stdout.toString("utf8").match(/S-\d-(?:\d+-)+\d+/)?.[0]
      if (!sid) throw new Error("Unable to resolve the current Windows user SID for Work Artifact ACL isolation")
      return sid
    })
  }
  return windowsUserSid
}

export async function secureWorkArtifactPrivateDirectory(directory: string): Promise<void> {
  if (process.platform !== "win32") {
    await fs.chmod(directory, 0o700)
    return
  }
  const sid = await currentWindowsUserSid()
  await Process.runHost(
    [windowsSystemExecutable("icacls.exe"), directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
    { timeoutMs: 10_000 },
  )
}

export const RuntimeReceiptIdentity = z
  .object({
    id: z.literal("officecli"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    lock_revision: z.string().regex(/^[a-f0-9]{64}$/),
    package_sha: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export type OfficeCliRunner = (input: {
  executionAuthority: SessionExecutionAuthority
  args: string[]
  cwd: string
  abort: AbortSignal
  timeoutMs?: number
  maxOutputBytes?: number
  onSpawned?: Process.RunOptions["onSpawned"]
}) => Promise<Process.Result>

export type OfficeRuntimeIdentity = {
  id: "officecli"
  label: string
  version: string
  lockRevision: string
  packageSha: string
}

export type OfficeRuntimeDependencies = {
  officeCliPath(): Promise<string>
  runtimeIdentity(): Promise<OfficeRuntimeIdentity>
  runOfficeCli: OfficeCliRunner
}

export async function prepareWorkArtifactRuntimeEnvironment(cwd: string): Promise<NodeJS.ProcessEnv> {
  const configuration = path.join(cwd, ".officecli-config")
  const cache = path.join(cwd, ".officecli-cache")
  const temporary = path.join(cwd, ".officecli-temp")
  await Promise.all([
    fs.mkdir(configuration, { recursive: true, mode: 0o700 }),
    fs.mkdir(cache, { recursive: true, mode: 0o700 }),
    fs.mkdir(temporary, { recursive: true, mode: 0o700 }),
  ])
  if (process.platform !== "win32") {
    await Promise.all([configuration, cache, temporary].map((directory) => fs.chmod(directory, 0o700)))
  }
  return {
    OFFICECLI_NO_AUTO_RESIDENT: "1",
    OFFICECLI_SKIP_UPDATE: "1",
    OFFICECLI_RESIDENT_FLUSH: "each",
    APPDATA: configuration,
    LOCALAPPDATA: cache,
    XDG_CONFIG_HOME: configuration,
    XDG_CACHE_HOME: cache,
    DOTNET_CLI_HOME: cache,
    HOME: configuration,
    USERPROFILE: configuration,
    TMP: temporary,
    TEMP: temporary,
    // CoreCLR appends per-process pipe names to TMPDIR in a fixed-size buffer.
    // The native command runs in cwd, so this still names the private directory above.
    TMPDIR: process.platform === "win32" ? temporary : path.basename(temporary),
    DOTNET_BUNDLE_EXTRACT_BASE_DIR: path.join(cache, "dotnet-bundle"),
  }
}

let verifiedOfficeRuntime:
  | Promise<{ executable: string; identity: OfficeRuntimeIdentity; lock: WorkArtifactRuntimeLock }>
  | undefined

async function verifyOfficeCliRuntime(): Promise<{
  executable: string
  identity: OfficeRuntimeIdentity
  lock: WorkArtifactRuntimeLock
}> {
  if (verifiedOfficeRuntime) return verifiedOfficeRuntime
  verifiedOfficeRuntime = (async () => {
    const { root, target, sourceLock } = await resolveWorkArtifactRuntimeLocation()
    const executable = path.join(root, "bin", target.os === "win32" ? "officecli.exe" : "officecli")
    const info = await fs.stat(executable).catch(() => undefined)
    if (!info?.isFile()) {
      const hint = sourceLock ? " Run bun run --cwd packages/opencorvus prepare:work-artifacts first." : ""
      throw new Error(`OfficeCLI runtime is unavailable: ${executable}.${hint}`)
    }
    if (process.platform !== "win32" && (info.mode & 0o111) !== 0o111) {
      throw new Error(`Packaged OfficeCLI runtime is not executable: ${executable}`)
    }
    const lock =
      sourceLock ??
      parseWorkArtifactRuntimeLock(
        JSON.parse(await fs.readFile(path.join(root, ...WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH.split("/")), "utf8")),
      )
    const manifest = await verifyWorkArtifactTargetPackageManifest({ root, target, lock })
    const runtime = officeCliRuntime(lock)
    const asset = runtime.assets.find(
      (candidate) => candidate.os === target.os && candidate.arch === target.arch && candidate.abi === target.abi,
    )
    if (!asset) {
      throw new Error(`Packaged OfficeCLI runtime lock has no asset for ${process.platform}-${process.arch}`)
    }
    const packaged = manifest.files.find(
      (file) => file.path === `bin/${process.platform === "win32" ? "officecli.exe" : "officecli"}`,
    )
    if (!packaged || packaged.kind !== "executable")
      throw new Error("Work Artifact target package manifest omits OfficeCLI")
    const identity = officeCliRuntimeIdentity(lock)
    return {
      executable,
      lock,
      identity: {
        ...identity,
        packageSha: packaged.sha256,
      },
    }
  })()
  return verifiedOfficeRuntime
}

export function createOfficeCliRunner(officeCliPath: () => Promise<string>): OfficeCliRunner {
  return async (input) => {
    const executable = await officeCliPath()
    const command = [executable, ...input.args]
    const options = {
      abort: input.abort,
      env: await prepareWorkArtifactRuntimeEnvironment(input.cwd),
      inactivityTimeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS,
      inactivityTimeoutMessage: `OfficeCLI was inactive for ${OFFICECLI_INACTIVITY_TIMEOUT_MS}ms`,
      onSpawned: input.onSpawned,
      timeoutMs: input.timeoutMs ?? WorkArtifactProfileRegistry.require("office.presentation@1").limits.wallClockMs,
      maxOutputBytes:
        input.maxOutputBytes ?? WorkArtifactProfileRegistry.require("office.presentation@1").limits.outputBytes,
    }
    try {
      return await (input.executionAuthority.kind === "task"
        ? Process.runTask({ taskID: input.executionAuthority.taskID, cwd: input.cwd }, command, options)
        : Process.runHost(command, { ...options, cwd: input.cwd }))
    } catch (error) {
      if (error instanceof Process.RunFailedError)
        throw new WorkArtifactRuntimeError(
          `OfficeCLI ${input.args[0]} failed`,
          { exit_code: error.code, stdout: error.stdout.toString("utf8"), stderr: error.stderr.toString("utf8") },
          error,
        )
      throw error
    }
  }
}

export const defaultOfficeRuntimeDependencies: OfficeRuntimeDependencies = {
  async officeCliPath() {
    return (await verifyOfficeCliRuntime()).executable
  },
  async runtimeIdentity() {
    return (await verifyOfficeCliRuntime()).identity
  },
  runOfficeCli: createOfficeCliRunner(() => defaultOfficeRuntimeDependencies.officeCliPath()),
}

export function projectID(ctxExtra?: Record<string, unknown>): string {
  return typeof ctxExtra?.projectID === "string" ? ctxExtra.projectID : Instance.project.id
}

export function workArtifactWorkspaceRoot(input: {
  executionAuthority: SessionExecutionAuthority
  projectRoot: string
}): string {
  return input.executionAuthority.kind === "task"
    ? ProjectRuntimePaths.taskWorkArtifactRuntimeRoot(input.projectRoot, input.executionAuthority.taskID)
    : ProjectRuntimePaths.rootSessionWorkArtifactRuntimeRoot(input.projectRoot, input.executionAuthority.sessionID)
}

export async function withOfficeWorkspace<T>(
  input: { executionAuthority: SessionExecutionAuthority; projectID: string; signal?: AbortSignal },
  fn: (directory: string) => Promise<T>,
): Promise<T> {
  input.signal?.throwIfAborted()
  const authority = input.executionAuthority
  if (authority.projectID !== input.projectID || authority.projectID !== Instance.project.id) {
    throw new Error(`Work Artifact execution project identity does not match ${input.projectID}`)
  }
  let projectRoot = Instance.project.worktree
  if (authority.kind === "task") {
    const task = requireTask(authority.taskID)
    if (task.project_id !== input.projectID || !sessionBelongsToTask(authority.sessionID, authority.taskID)) {
      throw new Error(`Work Artifact Task ${authority.taskID} execution identity is inconsistent`)
    }
    projectRoot = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: input.projectID })
  } else {
    const session = await Session.get(authority.sessionID)
    if (
      session.projectID !== input.projectID ||
      path.resolve(session.directory) !== path.resolve(authority.directory)
    ) {
      throw new Error(`Work Artifact conversation ${authority.sessionID} execution identity is inconsistent`)
    }
  }
  const root = workArtifactWorkspaceRoot({ executionAuthority: authority, projectRoot })
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  await secureWorkArtifactPrivateDirectory(root)
  const directory = await fs.mkdtemp(path.join(root, ".work-artifact-"))
  let failure: { cause: unknown } | undefined
  try {
    input.signal?.throwIfAborted()
    await secureWorkArtifactPrivateDirectory(directory)
    input.signal?.throwIfAborted()
    return await fn(directory)
  } catch (cause) {
    failure = { cause }
    throw cause
  } finally {
    try {
      await fs.rm(directory, { recursive: true, force: true })
    } catch (error) {
      if (failure) throw new AggregateError([failure.cause, error], "Office operation and workspace cleanup failed")
      throw error
    }
  }
}

async function assertSafeImageBytes(bytes: Buffer, label: string): Promise<void> {
  const metadata = await sharp(bytes, {
    animated: true,
    limitInputPixels: MAX_IMAGE_PIXELS,
    failOn: "warning",
  })
    .metadata()
    .catch((error) => {
      throw new Error(`${label} could not be decoded safely`, { cause: error })
    })
  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  const pages = metadata.pages ?? 1
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new Error(
      `${label} dimensions ${width}x${height} exceed ${MAX_IMAGE_DIMENSION}px or ${MAX_IMAGE_PIXELS} pixels`,
    )
  }
  if (pages !== 1) throw new Error(`${label} must be a single-frame image, found ${pages} frames`)
}

export const OfficeRendererIdentity = z.strictObject({
  id: z.literal("officecli-html-browser@1"),
  version: z.string().min(1),
  playwright_version: z.string().min(1),
  node_version: z.string().min(1),
})

export function officeRendererIdentity(render: Omit<z.infer<typeof OfficeRendererIdentity>, "id">) {
  const { version, playwright_version, node_version } = render
  return OfficeRendererIdentity.parse({ id: "officecli-html-browser@1", version, playwright_version, node_version })
}

export async function assertWorkArtifactRenderPng(
  bytes: Buffer, label: string, expected = { width: 1280, height: 720 },
): Promise<void> {
  if (
    bytes.byteLength < 8 ||
    !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    throw new Error(`${label} is not a PNG`)
  }
  const image = sharp(bytes, { animated: true, limitInputPixels: MAX_IMAGE_PIXELS, failOn: "warning" })
  const metadata = await image.metadata().catch(error => {
    throw new Error(`${label} could not be decoded safely`, { cause: error })
  })
  if (metadata.pages !== undefined && metadata.pages !== 1) throw new Error(`${label} must be single-frame`)
  if (metadata.width !== expected.width || metadata.height !== expected.height) {
    throw new Error(`${label} must be exactly ${expected.width}x${expected.height}, received ${metadata.width}x${metadata.height}`)
  }
  // Metadata alone accepts a truncated pixel stream.
  await image.raw().toBuffer()
}

export async function stagePicture(input: {
  signal?: AbortSignal
  projectID: string
  sourceUrl: string
  directory: string
  index: number
  maxBytes: number
}): Promise<{ destination: string; bytes: number }> {
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: input.projectID,
    url: input.sourceUrl,
    signal: input.signal,
    maxBytes: Math.min(MAX_IMAGE_BYTES, input.maxBytes),
  })
  const { reference, bytes } = snapshot
  const extension = new Map([
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["image/gif", "gif"],
  ]).get(reference.mime)
  if (!extension) throw new Error(`Office picture MIME is unsupported: ${reference.mime}`)
  if (reference.size > MAX_IMAGE_BYTES) throw new Error(`Office picture exceeds ${MAX_IMAGE_BYTES} bytes`)
  const validImage =
    (reference.mime === "image/png" &&
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (reference.mime === "image/jpeg" && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
    (reference.mime === "image/gif" && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) ||
    (reference.mime === "image/webp" &&
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP")
  if (!validImage) throw new Error(`Office picture bytes do not match declared MIME: ${reference.mime}`)
  await assertSafeImageBytes(bytes, "Office picture")
  const destination = path.join(input.directory, `picture-${input.index}.${extension}`)
  await fs.writeFile(destination, bytes, { flag: "wx", mode: 0o600, signal: input.signal })
  return { destination, bytes: bytes.byteLength }
}

const WorkArtifactErrorData = z.object({ message: z.string(), evidence: z.unknown() })

function workArtifactErrorMessage(label: string, evidence: unknown): string {
  const detail = JSON.stringify(evidence ?? null)
  return `${label}: ${detail.length > 4096 ? `${detail.slice(0, 4096)}…` : detail}`
}

export class WorkArtifactRuntimeError extends NamedError.create("WorkArtifactRuntimeError", WorkArtifactErrorData) {
  constructor(label: string, evidence: Readonly<Record<string, unknown>>, cause?: unknown) {
    super({ message: workArtifactErrorMessage(label, evidence), evidence }, { cause })
  }
}

export function parseWorkArtifactRuntimeJson(stdout: Uint8Array, label: string): Record<string, unknown> {
  if (stdout.length > 2 * 1024 * 1024) throw new Error(`${label} returned excessive JSON output`)
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(stdout).toString("utf8"))
  } catch (error) {
    throw new Error(`${label} returned invalid JSON`, { cause: error })
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} returned a non-object`)
  const record = value as Record<string, unknown>
  if (record.success !== true) throw new WorkArtifactRuntimeError(`${label} did not report success`, record)
  return record
}

export class WorkArtifactBatchError extends NamedError.create("WorkArtifactBatchError", WorkArtifactErrorData) {
  constructor(evidence: unknown) {
    super({
      message: workArtifactErrorMessage("OfficeCLI batch did not complete the entire authoring plan", evidence),
      evidence: evidence ?? null,
    })
  }
}

export function assertCompleteWorkArtifactBatch(result: Record<string, unknown>, expectedCommands: number): void {
  const parsed = z
    .object({
      results: z.array(z.object({ index: z.number().int(), success: z.boolean() })),
      summary: z.object({
        total: z.number().int(),
        executed: z.number().int(),
        succeeded: z.number().int(),
        failed: z.number().int(),
        skipped: z.number().int(),
      }),
    })
    .safeParse(result.data)
  if (!parsed.success) throw new WorkArtifactBatchError(result.data)
  const { results, summary } = parsed.data
  if (
    summary.total !== expectedCommands ||
    summary.executed !== expectedCommands ||
    summary.succeeded !== expectedCommands ||
    summary.failed !== 0 ||
    summary.skipped !== 0 ||
    results.length !== expectedCommands ||
    results.some((result, index) => result.index !== index || result.success !== true)
  )
    throw new WorkArtifactBatchError(result.data)
}

function workArtifactRuntimeIssueError(result: Record<string, unknown>, label: string): Error {
  return new WorkArtifactRuntimeError(`${label} reported Office issues`, { report: result.data ?? null })
}

export function assertZeroWorkArtifactRuntimeIssueCount(result: Record<string, unknown>, label: string): void {
  const data = result.data
  if (!data || typeof data !== "object" || Array.isArray(data) || (data as Record<string, unknown>).count !== 0)
    throw workArtifactRuntimeIssueError(result, label)
}

// The pinned OfficeCLI DocumentIssue protocol uses Error=0, Warning=1, Info=2.
// Information remains visible in the original Tool result for editorial review.
const WorkArtifactRuntimeIssueReport = z
  .object({
    count: z.number().int().nonnegative(),
    issues: z.array(z.object({ severity: z.union([z.literal(0), z.literal(1), z.literal(2)]) }).passthrough()),
  })
  .passthrough()

export function assertWorkArtifactRuntimeIssues(result: Record<string, unknown>, label: string) {
  const parsed = WorkArtifactRuntimeIssueReport.safeParse(result.data)
  if (
    !parsed.success ||
    parsed.data.count !== parsed.data.issues.length ||
    parsed.data.issues.some((issue) => issue.severity !== 2)
  )
    throw workArtifactRuntimeIssueError(result, label)
  return parsed.data
}

export function createOfficeRunner(
  input: {
    executionAuthority: SessionExecutionAuthority
    abort: AbortSignal
    dependencies?: OfficeRuntimeDependencies
  },
  directory: string,
  deadline: number,
  limits: { outputBytes: number; wallClockMs: number },
) {
  let bytes = 0
  return {
    get bytes() {
      return bytes
    },
    async run(args: string[]) {
      const maxOutputBytes = limits.outputBytes - bytes
      if (maxOutputBytes < 1) throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
      const result = await (input.dependencies ?? defaultOfficeRuntimeDependencies).runOfficeCli({
        executionAuthority: input.executionAuthority,
        args,
        cwd: directory,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxOutputBytes,
      })
      bytes += result.stdout.byteLength + result.stderr.byteLength
      if (bytes > limits.outputBytes)
        throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return result
    },
    async json(args: string[]) {
      return parseWorkArtifactRuntimeJson((await this.run(args)).stdout, "OfficeCLI")
    },
  }
}

function isSupportedCreatedPptxPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "ppt/presentation.xml" ||
    name === "ppt/_rels/presentation.xml.rels" ||
    name === "ppt/tableStyles.xml" ||
    /^ppt\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/slideMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/_rels\/slideMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slideLayouts\/slideLayout[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideLayouts\/_rels\/slideLayout[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slides\/slide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/_rels\/slide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesSlides\/notesSlide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesSlides\/_rels\/notesSlide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/notesMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesMasters\/_rels\/notesMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
    /^ppt\/media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name)
  )
}

const worksheetPart = /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/

function isSupportedCreatedWorkbookPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "xl/workbook.xml" ||
    name === "xl/_rels/workbook.xml.rels" ||
    name === "xl/styles.xml" ||
    name === "xl/sharedStrings.xml" ||
    name === "xl/calcChain.xml" ||
    /^xl\/metadata[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/drawing[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/_rels\/drawing[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    worksheetPart.test(name) ||
    /^xl\/worksheets\/_rels\/sheet[1-9][0-9]*\.xml\.rels$/.test(name)
  )
}

function officePackageReader(bytes: Buffer) {
  // The one-shot inspector already runs in a supervised process. A worker
  // pool would keep it alive after the final entry and consume the parser budget.
  // Copy only the Buffer view, excluding unrelated pooled bytes.
  return new ZipReader(new Uint8ArrayReader(Uint8Array.from(bytes)), { useWebWorkers: false })
}

async function inspectEmbeddedWorkbook(bytes: Buffer, addExpandedBytes: (bytes: number) => void): Promise<void> {
  const reader = officePackageReader(bytes)
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`embedded workbook entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalized = new Set<string>()
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((part) => part === "." || part === "..")
      ) {
        throw new Error(`embedded workbook contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name) || normalized.has(name.toLowerCase()))
        throw new Error(`embedded workbook contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      normalized.add(name.toLowerCase())
      if (entry.encrypted) throw new Error(`embedded workbook contains an encrypted ZIP entry: ${name}`)
      if (!isSupportedCreatedWorkbookPart(name))
        throw new Error(`embedded workbook contains an unsupported create-only OOXML part: ${name}`)
      const data = await readZipEntryBounded({
        entry,
        name: `embedded workbook/${name}`,
        entryLimit: MAX_XML_PART_BYTES,
        addExpandedBytes,
      })
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
      if (/<!DOCTYPE|<!ENTITY/i.test(text))
        throw new Error(`embedded workbook contains a document type or entity declaration: ${name}`)
      if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
        throw new Error(`embedded workbook contains an external package relationship: ${name}`)
      }
      if (/macroEnabled|vbaProject|activeX|oleObject/i.test(text)) {
        throw new Error(`embedded workbook declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
      }
    }
    for (const required of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"]) {
      if (!names.has(required)) throw new Error(`embedded workbook is missing required package entry: ${required}`)
    }
  } finally {
    await reader.close()
  }
}

const OfficePackageInspection = z.object({
  unitCount: z.number(),
  entryCount: z.number(),
  uncompressedBytes: z.number(),
  worksheetNumbers: z.array(z.object({
    name: z.string(),
    values: z.record(z.string(), z.number().finite()),
  })).optional(),
  storedFunctionCounts: z.record(z.string(), z.number().int().positive()).optional(),
})
type OfficePackageInspection = z.infer<typeof OfficePackageInspection>

/** The worksheet part name is a relationship target, not a sheet ordinal.
 * Resolve it from the exact same bounded package as the cell values. */
function workbookNumberIndex() {
  const sheets = new Map<string, string>()
  const targets = new Map<string, string>()
  const parts = new Map<string, Record<string, number>>()
  return {
    recordPart(name: string, values: Record<string, number>) {
      parts.set(name, values)
    },
    readRelationships(text: string) {
      const xml = xmlParser(true, { xmlns: true, position: false })
      xml.onopentag = tag => {
        if (!("uri" in tag) || tag.local !== "Relationship") return
        const { Type, Id, Target } = tag.attributes
        if (!Type?.value.endsWith("/worksheet")) return
        if (!Id || !Target || targets.has(Id.value)) throw new Error("Invalid worksheet relationship")
        const target = path.posix.resolve("/xl", Target.value).slice(1)
        if (!worksheetPart.test(target)) throw new Error("Invalid worksheet part path")
        targets.set(Id.value, target)
      }
      xml.write(text).close()
    },
    readWorkbook(text: string) {
      const xml = xmlParser(true, { xmlns: true, position: false })
      xml.onopentag = tag => {
        if (!("uri" in tag) || tag.local !== "sheet") return
        const name = tag.attributes.name?.value
        const id = Object.values(tag.attributes).find(attr => attr.local === "id" && attr.uri.endsWith("/relationships"))?.value
        if (!id || !name || sheets.has(name)) throw new Error("Invalid workbook sheet identity")
        sheets.set(name, id)
      }
      xml.write(text).close()
    },
    resolve() {
      return [...sheets].map(([name, id]) => {
        const target = targets.get(id)
        const values = target && parts.get(target)
        if (!values) throw new Error(`Missing physical worksheet for ${name}`)
        return { name, values }
      })
    },
  }
}

/** The stored numeric literal is the worksheet cell's v element. Display
 * text can be rounded, including percentage text reported by OfficeCLI. */
function collectWorksheetFacts(text: string, counts: Map<string, number>, includeNumbers: boolean) {
  const xml = xmlParser(true, { xmlns: true, position: false })
  const path: string[] = []
  const numbers: Record<string, number> = Object.create(null)
  let formula: string | undefined
  let address: string | undefined
  let literal: string | undefined
  xml.onopentag = (tag) => {
    const spreadsheet =
      "uri" in tag &&
      (tag.uri === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
        tag.uri === "http://purl.oclc.org/ooxml/spreadsheetml/main")
    path.push(spreadsheet ? tag.local : "")
    if (includeNumbers && spreadsheet && path.length === 4 && path.join("/") === "worksheet/sheetData/row/c") {
      const type = tag.attributes.t?.value
      address = type === undefined || type === "n" ? tag.attributes.r?.value : undefined
    }
    if (path.length === 5 && path.join("/") === "worksheet/sheetData/row/c/f") {
      formula = ""
      address = undefined
    }
    if (address && path.length === 5 && path[4] === "v") literal = ""
  }
  xml.ontext = xml.oncdata = (value) => {
    if (formula !== undefined) formula += value
    if (literal !== undefined) literal += value
  }
  xml.onclosetag = () => {
    if (formula !== undefined && path.length === 5) {
      countStoredExcelFunctions(formula, counts)
      formula = undefined
    }
    if (path.length === 4) {
      if (address && literal?.trim()) {
        const value = Number(literal)
        if (!Number.isFinite(value) || Object.hasOwn(numbers, address)) throw new Error(`Invalid worksheet number at ${address}`)
        numbers[address] = value
      }
      address = undefined
      literal = undefined
    }
    path.pop()
  }
  xml.write(text).close()
  return numbers
}

export async function inspectOfficePackageUnsafe(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  includeNumbers = false,
): Promise<OfficePackageInspection> {
  if (bytes.byteLength > OFFICE_PROFILE_LIMITS.inputBytes)
    throw new Error(`Office package exceeds ${OFFICE_PROFILE_LIMITS.inputBytes} bytes`)
  const reader = officePackageReader(bytes)
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Office package entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalizedNames = new Set<string>()
    const numbers = format === "xlsx" && includeNumbers ? workbookNumberIndex() : undefined
    const storedFunctions = format === "xlsx" ? new Map<string, number>() : undefined
    let uncompressedBytes = 0
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((segment) => segment === "." || segment === "..")
      ) {
        throw new Error(`Office package contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name)) throw new Error(`Office package contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      const normalizedName = name.toLowerCase()
      if (normalizedNames.has(normalizedName)) {
        throw new Error(`Office package contains a case-insensitive duplicate ZIP entry: ${name}`)
      }
      normalizedNames.add(normalizedName)
      if (entry.encrypted) throw new Error(`Office package contains an encrypted ZIP entry: ${name}`)
      const supportedPart =
        format === "pptx"
          ? isSupportedCreatedPptxPart(name)
          : format === "xlsx"
            ? isSupportedCreatedWorkbookPart(name)
            : name === "[Content_Types].xml" ||
              name === "_rels/.rels" ||
              /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
              /^word\/(?:document|styles|settings|fontTable|webSettings|numbering|footnotes)\.xml$/.test(name) ||
              /^word\/(?:header|footer)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/_rels\/(?:(?:header|footer)[1-9][0-9]*|footnotes)\.xml\.rels$/.test(name) ||
              /^word\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
              /^word\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
              /^(?:word\/)?media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name) ||
              name === "word/_rels/document.xml.rels"
      if (!supportedPart) {
        throw new Error(`Office package contains an unsupported create-only OOXML part: ${name}`)
      }
      if (entry.uncompressedSize > MAX_UNCOMPRESSED_BYTES - uncompressedBytes) {
        throw new Error(`Office package uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
      }
      const entryLimit = /\.(xml|rels)$/i.test(name)
        ? MAX_XML_PART_BYTES
        : /^(?:ppt\/|word\/)?media\//.test(name)
          ? MAX_IMAGE_BYTES
          : MAX_UNCOMPRESSED_BYTES
      const addExpandedBytes = (count: number) => {
        uncompressedBytes += count
        if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new Error(`Office package actual uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
        }
      }
      const data = await readZipEntryBounded({ entry, name: `Office package/${name}`, entryLimit, addExpandedBytes })
      if (/\.(xml|rels)$/i.test(name)) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
        if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
          throw new Error(`Office package contains a document type or entity declaration: ${name}`)
        }
        if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
          throw new Error(`Office package contains an external package relationship: ${name}`)
        }
        if (
          (name === "[Content_Types].xml" || /\.rels$/i.test(name)) &&
          /macroEnabled|vbaProject|activeX|oleObject/i.test(text)
        ) {
          throw new Error(`Office package declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
        }
        if (name === "xl/workbook.xml") numbers?.readWorkbook(text)
        if (name === "xl/_rels/workbook.xml.rels") numbers?.readRelationships(text)
        if (storedFunctions && worksheetPart.test(name)) {
          const values = collectWorksheetFacts(text, storedFunctions, Boolean(numbers))
          numbers?.recordPart(name, values)
        }
      }
      if (/^(?:ppt\/|word\/)?media\//.test(name)) {
        await assertSafeImageBytes(data, `Office package media part ${name}`)
      }
      if (/^(?:ppt|word)\/embeddings\/.+\.xlsx$/i.test(name)) {
        await inspectEmbeddedWorkbook(data, addExpandedBytes)
      }
    }
    for (const required of [
      "[Content_Types].xml",
      "_rels/.rels",
      format === "pptx" ? "ppt/presentation.xml" : format === "docx" ? "word/document.xml" : "xl/workbook.xml",
    ]) {
      if (!names.has(required)) throw new Error(`Office package is missing required package entry: ${required}`)
    }
    const unitCount =
      format === "docx"
        ? 1
        : [...names].filter((name) =>
            (format === "pptx" ? /^ppt\/slides\/slide[1-9][0-9]*\.xml$/ : worksheetPart).test(name),
          ).length
    if (unitCount === 0 || unitCount > OFFICE_PROFILE_LIMITS.pagesOrFrames) {
      throw new Error(`Office package unit count ${unitCount} is unsupported`)
    }
    return {
      unitCount,
      entryCount: entries.length,
      uncompressedBytes,
      ...(numbers && { worksheetNumbers: numbers.resolve() }),
      ...(storedFunctions ? { storedFunctionCounts: Object.fromEntries(storedFunctions) } : {}),
    }
  } finally {
    await reader.close()
  }
}

export async function inspectOfficePackage(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  options: { abort?: AbortSignal; timeoutMs?: number; includeNumbers?: boolean } = {},
): Promise<OfficePackageInspection> {
  const timeoutMs = Math.min(
    options.timeoutMs ?? OFFICE_PROFILE_LIMITS.parserWallClockMs,
    OFFICE_PROFILE_LIMITS.parserWallClockMs,
  )
  if (options.abort?.aborted) throw new Error("Work Artifact Office package inspection was cancelled")
  const command = isCompiledBinaryRuntime()
    ? [process.execPath]
    : [process.execPath, fileURLToPath(new URL("./presentation-inspector-process.ts", import.meta.url))]
  const result = await Process.runHost(command, {
    abort: options.abort,
    env: {
      OPENCORVUS_INTERNAL_WORK_ARTIFACT_INSPECTOR: "1",
      OPENCORVUS_INTERNAL_WORK_ARTIFACT_FORMAT: format,
      OPENCORVUS_INTERNAL_WORK_ARTIFACT_NUMBERS: options.includeNumbers ? "1" : "0",
    },
    timeoutMs,
    maxOutputBytes: options.includeNumbers ? OFFICE_PROFILE_LIMITS.outputBytes : 1024 * 1024,
    input: (async function* () {
      yield bytes
    })(),
  }).catch((error) => {
    if (error instanceof Error && error.message.includes(`timed out after ${timeoutMs}ms`)) {
      throw new Error(`Work Artifact Office package inspection exceeded ${timeoutMs}ms`, { cause: error })
    }
    throw error
  })
  const response = z
    .object({
      ok: z.boolean(),
      value: OfficePackageInspection.optional(),
      error: z.string().optional(),
    })
    .parse(JSON.parse(result.stdout.toString("utf8")))
  if (!response.ok || !response.value) throw new Error(response.error ?? "Office package inspection failed")
  return response.value
}
