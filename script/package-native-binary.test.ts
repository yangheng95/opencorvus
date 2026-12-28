import { nativeInstallBundle } from "./fixture/native-install-bundle"
import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import {
  OVERLAY_PAYLOAD_STAMP_FILE,
  writeOverlayPayloadStamp,
} from "../packages/opencorvus/script/build-overlay-payload-stamp"
import {
  macOSCodeSignCommand,
  macOSPolicy,
  machOArchitectures,
  machODeploymentTarget,
  verifyMachOSlice,
} from "./macos-codesign"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  finalizeNativeBinaryArtifact,
  nativeBinaryArchiveExtractionCommand,
  nativeBinaryArchiveListingCommand,
  nativeBinaryBuildCommands,
  nativeBinaryBuildEnv,
  nativeBinarySmokeCommands,
  runNativeBinarySmokeCommand,
} from "./package-native-binary"

test("the installer accepts the current native bundle and preserves its packaged files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "native install "))
  try {
    const home = path.join(root, "isolated")
    const { artifact, files } = await nativeInstallBundle(root)
    const bash =
      process.platform === "win32"
        ? path.resolve(
            execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim(),
            "../../../bin/bash.exe",
          )
        : "bash"
    const shellPath = (file: string) => file.replaceAll("\\", "/")
    execFileSync(bash, ["./install", "--bundle", shellPath(artifact.bundleDir), "--no-modify-path"], {
      cwd: path.resolve(import.meta.dir, ".."),
      env: {
        ...process.env,
        HOME: shellPath(root),
        SHELL: "bash",
        OPENCORVUS_HOME: shellPath(home),
        GITHUB_ACTIONS: "false",
        BASH_ENV: "",
      },
      windowsHide: true,
      timeout: 20_000,
    })
    for (const file of files) {
      const relative = path.relative(artifact.bundleDir, file)
      expect(await fs.readFile(path.join(home, "bin", relative))).toEqual(await fs.readFile(file))
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}, 30_000)

test("native binary build environment retains the selected release identity", () => {
  expect(nativeBinaryBuildEnv({ OPENCORVUS_CHANNEL: "latest" }, "0.0.37-beta")).toMatchObject({
    OPENCORVUS_CHANNEL: "latest",
    OPENCORVUS_VERSION: "0.0.37-beta",
  })
})

test("native binary build prepares the complete public package dependency chain before its runtime consumers", () => {
  const repoRoot = path.resolve("clean-native-binary-source")

  expect(nativeBinaryBuildCommands(repoRoot)).toEqual([
    {
      label: "Util build",
      cwd: path.join(repoRoot, "packages", "util"),
      argv: ["bun", "run", "build"],
    },
    {
      label: "SDK build",
      cwd: repoRoot,
      argv: ["bun", "packages/sdk/js/script/build.ts"],
    },
    {
      label: "Plugin build",
      cwd: path.join(repoRoot, "packages", "plugin"),
      argv: ["bun", "run", "build"],
    },
    {
      cwd: path.join(repoRoot, "packages", "overlay"),
      argv: ["bun", "run", "build:vite"],
    },
    {
      cwd: path.join(repoRoot, "packages", "opencorvus"),
      argv: ["bun", "run", "script/build.ts", "--single", "--baseline", "--no-clean"],
    },
  ])
})

test("native binary smoke applies the locked OfficeCLI non-resident update policy", () => {
  const bundleDir = path.resolve("native-output", "opencorvus-linux-x64")
  const commands = nativeBinarySmokeCommands(
    {
      id: "opencorvus-linux-x64",
      bundleDir,
      executable: path.join(bundleDir, "opencorvus"),
      archive: path.resolve("native-output", "opencorvus-linux-x64.tar.gz"),
    },
    "linux",
    "x64",
  )

  expect(commands.find((command) => command.label === "officecli")?.env).toEqual({
    OFFICECLI_NO_AUTO_RESIDENT: "1",
    OFFICECLI_SKIP_UPDATE: "1",
  })
})

test("native binary smoke executes with locked policy over the inherited environment", async () => {
  const output = await runNativeBinarySmokeCommand(
    {
      label: "officecli",
      argv: [
        process.execPath,
        "-e",
        "console.log(JSON.stringify({ caller: process.env.CALLER_FACT, resident: process.env.OFFICECLI_NO_AUTO_RESIDENT, update: process.env.OFFICECLI_SKIP_UPDATE }))",
      ],
      env: {
        OFFICECLI_NO_AUTO_RESIDENT: "1",
        OFFICECLI_SKIP_UPDATE: "1",
      },
    },
    {
      ...process.env,
      CALLER_FACT: "retained",
      OFFICECLI_NO_AUTO_RESIDENT: "caller",
      OFFICECLI_SKIP_UPDATE: "caller",
    },
  )

  expect(JSON.parse(output)).toEqual({ caller: "retained", resident: "1", update: "1" })
})

test("native archive verification runs tar from the archive directory", () => {
  const archive = path.resolve("native-output", "opencorvus-windows-x64.tar.gz")

  expect(nativeBinaryArchiveListingCommand(archive)).toEqual({
    cwd: path.dirname(archive),
    argv: ["tar", "-tvzf", "opencorvus-windows-x64.tar.gz"],
  })

  const destination = path.resolve("native-output", "verified")
  expect(nativeBinaryArchiveExtractionCommand(archive, destination)).toEqual({
    cwd: path.dirname(archive),
    argv: ["tar", "-xzf", "opencorvus-windows-x64.tar.gz", "-C", destination],
  })
})

const developerID = "Developer ID Application: Example Corp (AB12CDE345)"
const macPolicy = macOSPolicy("arm64", { APPLE_SIGNING_IDENTITY: developerID })
const macFile = "/tmp/Open Corvus/opencorvus"

test("Tauri, the native archive and the embedded payload share the declared macOS deployment policy", async () => {
  const config = await Bun.file(new URL("../packages/overlay/src-tauri/tauri.conf.json", import.meta.url)).json()
  expect(config.bundle.macOS).toMatchObject({ minimumSystemVersion: "13.0", hardenedRuntime: true })
  expect(macOSPolicy("x64", {})).toEqual({
    architecture: "x86_64",
    minimumSystemVersion: config.bundle.macOS.minimumSystemVersion,
    identity: "-",
  })
  expect(macPolicy).toEqual({
    architecture: "arm64",
    minimumSystemVersion: config.bundle.macOS.minimumSystemVersion,
    identity: developerID,
  })
})

test("ad-hoc signing applies Hardened Runtime locally", () => {
  expect(macOSCodeSignCommand(macFile, macOSPolicy("x64", { APPLE_SIGNING_IDENTITY: "-" }))).toEqual([
    "codesign",
    "--force",
    "--sign",
    "-",
    "--options",
    "runtime",
    macFile,
  ])
})

test("a release requires a full Developer ID Application identity", () => {
  expect(() => macOSPolicy("arm64", { APPLE_SIGNING_IDENTITY: "Developer ID Installer: Example Corp" })).toThrow(
    "APPLE_SIGNING_IDENTITY must be '-' or the full Developer ID Application identity",
  )
})

test("Developer ID signing timestamps every image and scopes entitlements to the selected executable", () => {
  const entitlements = "/tmp/Open Corvus/engine.plist"
  const library = "/tmp/Open Corvus/driver.dylib"
  expect(macOSCodeSignCommand(macFile, { identity: developerID, entitlements })).toEqual([
    "codesign",
    "--force",
    "--sign",
    developerID,
    "--options",
    "runtime",
    "--timestamp",
    "--entitlements",
    entitlements,
    macFile,
  ])
  expect(macOSCodeSignCommand(library, macPolicy)).toEqual([
    "codesign",
    "--force",
    "--sign",
    developerID,
    "--options",
    "runtime",
    "--timestamp",
    library,
  ])
})

const loadCommands = `Load command 8
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 13.0
      sdk 15.2
   ntools 1
     tool 3
  version 1100.0
Load command 9
      cmd LC_MAIN
  cmdsize 24`
const signature = `Executable=${macFile}
CodeDirectory v=20500 size=468 flags=0x10000(runtime) hashes=4+3 location=embedded
Authority=${developerID}
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=Dec 29, 2026 at 09:24:18
TeamIdentifier=AB12CDE345`
const adHoc = "CodeDirectory v=20500 size=480 flags=0x10002(adhoc,runtime) hashes=4+3\nSignature=adhoc"

test("Mach-O inspection checks thin and universal images and reads the deployment target of each slice", () => {
  expect(machOArchitectures("arm64\n", macPolicy.architecture)).toEqual(["arm64"])
  expect(machOArchitectures("x86_64 arm64\n", macOSPolicy("x64", {}).architecture)).toEqual(["x86_64", "arm64"])
  expect(verifyMachOSlice({ loadCommands, signature, policy: macPolicy, mainExecutable: true })).toEqual({
    target: "13.0",
    identity: developerID,
    hardenedRuntime: true,
  })
  expect(
    verifyMachOSlice({
      loadCommands: "cmd LC_VERSION_MIN_MACOSX\n cmdsize 16\n version 10.15.7\n sdk 14.4",
      signature: adHoc,
      policy: macOSPolicy("x64", {}),
    }),
  ).toEqual({ target: "10.15.7", identity: "-", hardenedRuntime: true })
  expect(machODeploymentTarget(loadCommands.replace("platform 1", "platform MACOS"))).toBe("13.0")
})

test("Mach-O inspection reports the exact architecture, platform and deployment conflict", () => {
  const verify = (commands: string, mainExecutable = false) =>
    verifyMachOSlice({ loadCommands: commands, signature, policy: macPolicy, mainExecutable })
  expect(() => machOArchitectures("x86_64", "arm64")).toThrow("Mach-O architecture mismatch")
  expect(() => verify("cmd LC_MAIN\n cmdsize 24")).toThrow("Expected one macOS deployment command")
  expect(() => verify(loadCommands.replace("platform 1", "platform 2"))).toThrow("Mach-O platform is not macOS")
  expect(() => verify(loadCommands.replace("minos 13.0", "minos 13.0.1"))).toThrow(
    "Mach-O deployment target 13.0.1 conflicts with macOS 13.0",
  )
  expect(() => verify(loadCommands.replace("minos 13.0", "minos 12.0"), true)).toThrow(
    "Mach-O deployment target 12.0 conflicts with macOS 13.0",
  )
})

test("Mach-O verification requires the chosen leaf authority, secure timestamp and actual runtime flag", () => {
  const verify = (evidence: string) => verifyMachOSlice({ loadCommands, signature: evidence, policy: macPolicy })
  expect(() => verify(adHoc)).toThrow("Mach-O signing identity mismatch")
  expect(() => verify(signature.replace(developerID, "Developer ID Application: Other (0000000000)"))).toThrow(
    "Mach-O signing identity mismatch",
  )
  expect(() => verify(signature.replace("Timestamp=", "Signed Time="))).toThrow("Missing Developer ID secure timestamp")
  expect(() => verify(signature.replace("0x10000(runtime)", "0x0(none)") + "\nRuntime Version=15.0")).toThrow(
    "Missing Mach-O Hardened Runtime flag",
  )
})

test("native finalization captures signed bytes in the final manifest before stamping the payload", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-native-finalization-"))
  const payload = path.join(root, "runtime.bin")
  const manifest = path.join(root, "manifest.json")
  const events: string[] = []
  try {
    await fs.writeFile(payload, "staged")
    await finalizeNativeBinaryArtifact({
      smoke: async () => {
        events.push("smoke")
        await fs.appendFile(payload, "-initialized")
      },
      sign: async () => {
        events.push("sign")
        await fs.appendFile(payload, "-signed")
      },
      writeManifest: async () => {
        events.push("manifest")
        await fs.writeFile(manifest, JSON.stringify({ payload: await fs.readFile(payload, "utf8") }))
      },
      writeStamp: async () => {
        events.push("stamp")
        await writeOverlayPayloadStamp(root)
      },
      verify: async () => {
        events.push("verify")
        expect(await Bun.file(manifest).json()).toEqual({ payload: "staged-initialized-signed" })
        expect(await Bun.file(path.join(root, OVERLAY_PAYLOAD_STAMP_FILE)).json()).toMatchObject({
          version: 2,
          files: 2,
        })
      },
    })
    expect(events).toEqual(["smoke", "sign", "manifest", "stamp", "verify"])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
