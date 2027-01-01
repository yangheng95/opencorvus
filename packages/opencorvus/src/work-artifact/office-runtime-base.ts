import { readRegularFile } from "@/task-artifact/verified-window"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { requireTask } from "@/engine/store"
import { sessionBelongsToTask, type SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { Process } from "@/util/process"
import { WorkArtifactRuntimeError, parseWorkArtifactRuntimeJson } from "./office-runtime-result"
import { isCompiledBinaryRuntime } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import { OFFICE_PROFILE_LIMITS, WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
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
import {
  MAX_IMAGE_BYTES, OfficePackageInspection, inspectOfficePackageUnsafe as inspectPackage, type WorkbookReadback,
} from "./office-package-inspection"
export * from "./office-runtime-result"

export const OFFICECLI_INACTIVITY_TIMEOUT_MS = 45_000
export { WORK_ARTIFACT_VALIDATION_RECEIPT_MIME } from "./office-delivery"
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

export function readBoundedFile(file: string, remainingBytes: number, label: string, signal?: AbortSignal) {
  return readRegularFile(file, label, undefined, signal, Math.min(remainingBytes, OFFICE_PROFILE_LIMITS.outputBytes))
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

export async function inspectOfficePackageUnsafe(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  workbookReadback?: WorkbookReadback,
): Promise<OfficePackageInspection> {
  return inspectPackage(assertSafeImageBytes, bytes, format, workbookReadback)
}

export async function inspectOfficePackage(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  options: { abort?: AbortSignal; timeoutMs?: number; workbookReadback?: WorkbookReadback } = {},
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
      OPENCORVUS_INTERNAL_WORK_ARTIFACT_WORKBOOK: options.workbookReadback ?? "",
    },
    timeoutMs,
    maxOutputBytes: options.workbookReadback ? OFFICE_PROFILE_LIMITS.outputBytes : 1024 * 1024,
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
