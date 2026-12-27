import path from "node:path"

const APPLICATION_DIRECTORY_NAME = "opencorvus"

export class OpenCorvusRuntimeRootError extends Error {
  readonly code = "INVALID_OPENCORVUS_HOME"

  constructor(message: string) {
    super(message)
    this.name = "OpenCorvusRuntimeRootError"
  }
}

export class OpenCorvusTestRuntimeIsolationError extends Error {
  readonly code = "INVALID_OPENCORVUS_TEST_RUNTIME"

  constructor(message: string) {
    super(message)
    this.name = "OpenCorvusTestRuntimeIsolationError"
  }
}

export type OpenCorvusRuntimePathInput = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  root?: string
}

export type OpenCorvusRuntimePaths = {
  root: string
  bin: string
  cache: string
  config: string
  data: string
  log: string
  state: string
  temporary: string
  overlay: string
  overlayEmbedded: string
  overlayWebview: string
}

function platformPath(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix
}

// A lone Windows root separator still depends on the process's current drive.
function fullyQualifiedWindowsRoot(root: string) {
  const value = root.replaceAll("/", "\\")
  if (/^[a-z]:\\/i.test(value)) return true
  if (value.startsWith("\\\\?\\")) {
    return /^\\\\\?\\(?:[a-z]:\\|UNC\\[^\\]+\\[^\\]+)/i.test(value)
  }
  return /^\\\\(?!\.\\)[^\\]+\\[^\\]+/.test(value)
}

// win32.normalize treats the device prefix as the root of extended UNC
// paths. Normalize only the absolute suffix so .. stops at the share.
export function normalizeWindowsDirectory(directory: string) {
  const value = directory.replaceAll("/", "\\")
  const share = /^\\\\(?:\?\\UNC\\)?[^\\]+\\[^\\]+/i.exec(value)?.[0]
  if (!share) return path.win32.normalize(value)
  const suffix = value.slice(share.length).replace(/^\\+/, "")
  return share + path.win32.normalize("\\" + suffix)
}

function explicitRoot(input: OpenCorvusRuntimePathInput) {
  const raw = input.root ?? input.env.OPENCORVUS_HOME
  if (raw === undefined) return
  const root = raw.trim()
  if (!root) throw new OpenCorvusRuntimeRootError("OPENCORVUS_HOME must not be blank")
  const paths = platformPath(input.platform)
  if (input.platform === "win32" ? !fullyQualifiedWindowsRoot(root) : !paths.isAbsolute(root)) {
    throw new OpenCorvusRuntimeRootError(`OPENCORVUS_HOME must be an absolute path: ${root}`)
  }
  return paths.resolve(input.platform === "win32" ? normalizeWindowsDirectory(root) : root)
}

function defaultRoot(input: OpenCorvusRuntimePathInput) {
  const paths = platformPath(input.platform)
  if (input.platform === "win32" ? !fullyQualifiedWindowsRoot(input.home) : !paths.isAbsolute(input.home)) {
    throw new OpenCorvusRuntimeRootError(`OpenCorvus user home must be an absolute path: ${input.home}`)
  }
  if (input.platform === "win32") {
    const localApplicationData = input.env.LOCALAPPDATA?.trim() || paths.join(normalizeWindowsDirectory(input.home), "AppData", "Local")
    if (!fullyQualifiedWindowsRoot(localApplicationData)) {
      throw new OpenCorvusRuntimeRootError(`LOCALAPPDATA must be an absolute path: ${localApplicationData}`)
    }
    return paths.join(normalizeWindowsDirectory(localApplicationData), APPLICATION_DIRECTORY_NAME)
  }
  if (input.platform === "darwin") {
    return paths.join(input.home, "Library", "Application Support", APPLICATION_DIRECTORY_NAME)
  }
  const crossDesktopGroupData = input.env.XDG_DATA_HOME?.trim() || paths.join(input.home, ".local", "share")
  if (!paths.isAbsolute(crossDesktopGroupData)) {
    throw new OpenCorvusRuntimeRootError(`XDG_DATA_HOME must be an absolute path: ${crossDesktopGroupData}`)
  }
  return paths.join(crossDesktopGroupData, APPLICATION_DIRECTORY_NAME)
}

function assertTestRuntimeIsolation(input: OpenCorvusRuntimePathInput, root: string) {
  if (!input.env.OPENCORVUS_TEST_HOME?.trim()) return
  const paths = platformPath(input.platform)
  const processRoot = input.env.OPENCORVUS_TEST_PROCESS_ROOT?.trim()
  if (!processRoot || (input.platform === "win32" ? !fullyQualifiedWindowsRoot(processRoot) : !paths.isAbsolute(processRoot))) {
    throw new OpenCorvusTestRuntimeIsolationError(
      "OPENCORVUS_TEST_HOME requires an absolute OPENCORVUS_TEST_PROCESS_ROOT from the test-runtime preload",
    )
  }
  const normalizedProcessRoot = input.platform === "win32" ? normalizeWindowsDirectory(processRoot) : paths.normalize(processRoot)
  const relative = paths.relative(normalizedProcessRoot, root)
  if (!relative || relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) {
    throw new OpenCorvusTestRuntimeIsolationError(
      `Test runtime root ${root} must be a child of OPENCORVUS_TEST_PROCESS_ROOT ${normalizedProcessRoot}`,
    )
  }
}

export function resolveOpenCorvusRuntimePaths(input: OpenCorvusRuntimePathInput): OpenCorvusRuntimePaths {
  const paths = platformPath(input.platform)
  const root = explicitRoot(input) ?? defaultRoot(input)
  assertTestRuntimeIsolation(input, root)
  const overlay = paths.join(root, "overlay")
  return {
    root,
    bin: paths.join(root, "bin"),
    cache: paths.join(root, "cache"),
    config: paths.join(root, "config"),
    data: paths.join(root, "data"),
    log: paths.join(root, "log"),
    state: paths.join(root, "state"),
    temporary: paths.join(root, "tmp"),
    overlay,
    overlayEmbedded: paths.join(overlay, "embedded"),
    overlayWebview: paths.join(overlay, "webview"),
  }
}
