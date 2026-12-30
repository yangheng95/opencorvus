import { $ } from "bun"
import fs from "node:fs/promises"
import path from "node:path"
import tauri from "../packages/overlay/src-tauri/tauri.conf.json" with { type: "json" }
import macOS from "../packages/overlay/src-tauri/tauri.macos.conf.json" with { type: "json" }

export const MACOS_ENGINE_ENTITLEMENTS_PATH = path.resolve(import.meta.dir, "macos-engine-entitlements.plist")

// Notarization-safe Hardened Runtime exceptions required only by the Bun and
// Node.js engine hosts (JavaScriptCore/V8 JIT, SharedArrayBuffer, Koffi FFI
// trampolines, and dlopen() of bundled native .node/.dylib addons).
export const MACOS_ENGINE_ENTITLEMENTS = Object.freeze([
  "com.apple.security.cs.allow-jit",
  "com.apple.security.cs.allow-unsigned-executable-memory",
  "com.apple.security.cs.disable-library-validation",
] as const)

export interface MacOSSignTarget {
  path: string
  entitlements?: string
  requiredEntitlements?: readonly string[]
}

// Updater credentials belong to Tauri alone. Keep the native tools' environment local to this shell.
export function macOSToolShell(env: NodeJS.ProcessEnv = process.env) {
  return new $.Shell().env(Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("TAURI_SIGNING_"))))
}

export function macOSPolicy(arch: string, env: NodeJS.ProcessEnv = process.env) {
  if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported macOS architecture: ${arch}`)
  // Tauri gives APPLE_SIGNING_IDENTITY precedence over its platform configuration.
  const identity = env.APPLE_SIGNING_IDENTITY ?? macOS.bundle.macOS.signingIdentity
  if (identity !== "-" && (!identity.startsWith("Developer ID Application: ") || identity !== identity.trim()))
    throw new Error("APPLE_SIGNING_IDENTITY must be '-' or the full Developer ID Application identity")
  return {
    architecture: arch === "x64" ? "x86_64" : "arm64",
    minimumSystemVersion: tauri.bundle.macOS.minimumSystemVersion,
    identity,
  }
}

type MacOSPolicy = ReturnType<typeof macOSPolicy>

export function macOSCodeSignCommand(file: string, options: { identity: string; entitlements?: string }) {
  return [
    "codesign",
    "--force",
    "--sign",
    options.identity,
    "--options",
    "runtime",
    ...(options.identity === "-" ? [] : ["--timestamp"]),
    ...(options.entitlements ? ["--entitlements", options.entitlements] : []),
    file,
  ]
}

export function machOArchitectures(output: string, expected: string): string[] {
  const architectures = output.trim().split(/\s+/)
  if (!architectures.includes(expected) || architectures.some((arch) => arch !== "x86_64" && arch !== "arm64"))
    throw new Error(`Mach-O architecture mismatch: expected ${expected}, observed ${output.trim()}`)
  return architectures
}

function versionNumber(version: string) {
  if (!/^\d+(?:\.\d+){0,2}$/.test(version)) throw new Error(`Invalid macOS version: ${version}`)
  const [major, minor = 0, patch = 0] = version.split(".").map(Number)
  if (major < 1 || major > 65535 || minor > 255 || patch > 255) throw new Error(`Invalid macOS version: ${version}`)
  return major * 65536 + minor * 256 + patch
}

// otool -l reports the deployment target separately from the build SDK version.
export function machODeploymentTarget(loadCommands: string): string {
  const targets = loadCommands
    .split(/^[ \t]*cmd[ \t]+/m)
    .slice(1)
    .filter((block) => /^LC_(?:BUILD_VERSION|VERSION_MIN_MACOSX)\b/.test(block))
  if (targets.length !== 1) throw new Error("Expected one macOS deployment command per Mach-O slice")
  const command = targets[0]!
  const modern = command.startsWith("LC_BUILD_VERSION")
  if (modern && !/^[ \t]*platform[ \t]+(?:1|macos)\s*$/im.test(command)) throw new Error("Mach-O platform is not macOS")
  const field = modern ? /^[ \t]*minos[ \t]+(\S+)\s*$/m : /^[ \t]*version[ \t]+(\S+)\s*$/m
  const target = field.exec(command)?.[1]
  if (!target) throw new Error("Missing Mach-O deployment target")
  return target
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
}

export function parseMacOSEntitlementsXml(xml: string): Map<string, boolean | null> {
  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, "")
  const plistMatch = /<plist\b[^>]*>([\s\S]*?)<\/plist\s*>/i.exec(withoutComments)
  if (!plistMatch) throw new Error("Missing macOS entitlements plist")
  const body = plistMatch[1]!
  const entries = new Map<string, boolean | null>()
  const tokenPattern = /<(\/?)([A-Za-z_][\w:.-]*)(?:\s+[^<>]*?)?(\/?)>/g
  let rootDictEntered = false
  let rootDictClosed = false
  let depth = 0
  let readingKeyStart: number | undefined
  let currentKey: string | undefined

  for (const match of body.matchAll(tokenPattern)) {
    const isClosing = match[1] === "/"
    const tag = match[2]!.toLowerCase()
    const isSelfClosing = match[3] === "/"
    const tokenStart = match.index!
    const tokenEnd = tokenStart + match[0].length

    if (!rootDictEntered) {
      if (tag === "dict" && !isClosing) {
        rootDictEntered = true
        if (isSelfClosing) {
          rootDictClosed = true
          break
        }
        depth = 1
      }
      continue
    }

    if (readingKeyStart !== undefined) {
      if (isClosing && tag === "key") {
        currentKey = decodeXmlEntities(body.slice(readingKeyStart, tokenStart)).trim()
        readingKeyStart = undefined
      } else {
        throw new Error("Malformed <key> entry in macOS entitlements plist")
      }
      continue
    }

    if (depth === 1) {
      if (isClosing) {
        if (tag === "dict") {
          rootDictClosed = true
          depth = 0
          break
        }
        throw new Error(`Unexpected closing tag </${tag}> in macOS entitlements plist`)
      }
      if (tag === "key" && !isSelfClosing) {
        readingKeyStart = tokenEnd
        continue
      }
      if (currentKey !== undefined) {
        if (tag === "true" && isSelfClosing) {
          entries.set(currentKey, true)
        } else if (tag === "false" && isSelfClosing) {
          entries.set(currentKey, false)
        } else {
          entries.set(currentKey, null)
          if (!isSelfClosing) depth += 1
        }
        currentKey = undefined
        continue
      }
      if (!isSelfClosing) depth += 1
    } else {
      if (isClosing) depth -= 1
      else if (!isSelfClosing) depth += 1
    }
  }

  if (!rootDictEntered || !rootDictClosed) {
    throw new Error("Invalid macOS entitlements plist dictionary")
  }
  return entries
}

export function verifyMachOEntitlements(xml: string, requiredKeys: readonly string[]): string[] {
  const entries = parseMacOSEntitlementsXml(xml)
  const missing = requiredKeys.filter((key) => entries.get(key) !== true)
  if (missing.length > 0) {
    throw new Error(`Missing required Mach-O entitlements: ${missing.join(", ")}`)
  }
  return [...requiredKeys]
}

export function verifyMachOSlice(input: {
  loadCommands: string
  signature: string
  policy: MacOSPolicy
  mainExecutable?: boolean
  entitlements?: string
  requiredEntitlements?: readonly string[]
}) {
  const { signature, policy } = input
  const target = machODeploymentTarget(input.loadCommands)
  const minimum = versionNumber(policy.minimumSystemVersion)
  const required = versionNumber(target)
  // The app targets the declared floor. Earlier-built dependencies can run there
  // only if that floor is at least their required OS version.
  if (required > minimum || (input.mainExecutable && required !== minimum))
    throw new Error(`Mach-O deployment target ${target} conflicts with macOS ${policy.minimumSystemVersion}`)

  const flags = /^CodeDirectory\b.*?\bflags=0x[\da-f]+\(([^)]*)\)/im.exec(signature)?.[1]?.split(",") ?? []
  if (!flags.includes("runtime")) throw new Error("Missing Mach-O Hardened Runtime flag")
  const authority = /^Authority=(.+)$/m.exec(signature)?.[1]
  const adHoc = /^Signature=adhoc$/m.test(signature)
  if (policy.identity === "-") {
    if (!adHoc || authority) throw new Error("Expected an ad-hoc Mach-O signature")
  } else {
    if (adHoc || authority !== policy.identity)
      throw new Error(`Mach-O signing identity mismatch: expected ${policy.identity}, observed ${authority}`)
    if (!/^Timestamp=\S.*$/m.test(signature)) throw new Error("Missing Developer ID secure timestamp")
  }
  const verifiedEntitlements =
    input.requiredEntitlements && input.requiredEntitlements.length > 0
      ? verifyMachOEntitlements(input.entitlements ?? "", input.requiredEntitlements)
      : []
  return {
    target,
    identity: policy.identity,
    hardenedRuntime: true,
    ...(verifiedEntitlements.length > 0 ? { entitlements: verifiedEntitlements } : {}),
  }
}

export async function verifyMachO(
  shell: $,
  file: string,
  policy: MacOSPolicy,
  options: { mainExecutable?: boolean; requiredEntitlements?: readonly string[] } = {},
) {
  // Require an Apple-issued Developer ID Application certificate as well as
  // matching the leaf authority's name. Ad-hoc signatures have no certificate.
  const requirement =
    policy.identity === "-"
      ? []
      : ["-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"]
  await shell`codesign --verify --strict --all-architectures ${requirement} ${file}`
  const architectures = machOArchitectures(await shell`lipo -archs ${file}`.text(), policy.architecture)
  for (const arch of architectures) {
    const loadCommands = await shell`otool -arch ${arch} -l ${file}`.text()
    // codesign writes display metadata to stderr, including on success.
    const display = await shell`codesign --display --verbose=4 --arch ${arch} ${file}`.quiet()
    const entitlements = options.requiredEntitlements?.length
      ? (await shell`codesign --display --entitlements - --xml --arch ${arch} ${file}`.quiet()).stdout.toString()
      : undefined
    try {
      verifyMachOSlice({
        loadCommands,
        signature: display.stderr.toString(),
        policy,
        mainExecutable: options.mainExecutable,
        entitlements,
        requiredEntitlements: options.requiredEntitlements,
      })
    } catch (error) {
      throw new Error(`${file} (${arch}): ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }
}

export async function signMacOSBinaries(shell: $, files: readonly MacOSSignTarget[], policy: MacOSPolicy) {
  for (const file of files) {
    if (file.entitlements) {
      await fs.access(file.entitlements)
    }
    const argv = macOSCodeSignCommand(file.path, { identity: policy.identity, entitlements: file.entitlements })
    await shell`${argv}`
    await verifyMachO(shell, file.path, policy, { requiredEntitlements: file.requiredEntitlements })
  }
}
