import type { $ } from "bun"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { macOSPolicy, macOSToolShell, verifyMachO } from "../../../script/macos-codesign"
import { overlayBundleArchitecture } from "../../../script/release-asset-contract"
import { discoverArtifactBinaryPaths } from "../../opencorvus/script/runtime-executable-contract"
import type { OverlayArtifactArch } from "./artifact-names"

export const CREATE_DMG_VERSION = "1.3.0"

type Point = { x: number; y: number }
export type DmgConfiguration = {
  productName: string
  version: string
  bundle: {
    icon: string[]
    macOS: {
      minimumSystemVersion: string
      dmg: { windowSize: { width: number; height: number }; appPosition: Point; applicationFolderPosition: Point }
    }
  }
}

export function requireCreateDmgVersion(observed: string): string {
  const version = observed.trim()
  if (version !== CREATE_DMG_VERSION)
    throw new Error(`DMG packaging requires create-dmg ${CREATE_DMG_VERSION}; observed ${JSON.stringify(version)}`)
  return version
}

export function dmgCommand(input: {
  configuration: DmgConfiguration
  arch: OverlayArtifactArch
  configurationDirectory: string
  source: string
  outputDirectory: string
  ci: boolean
}) {
  const { configuration: config } = input
  if (
    path.basename(config.productName) !== config.productName ||
    !config.productName ||
    [".", ".."].includes(config.productName)
  )
    throw new Error("DMG product name must be a single filename")
  const { appPosition, applicationFolderPosition, windowSize } = config.bundle.macOS.dmg
  const icon = config.bundle.icon.find((file) => path.extname(file) === ".icns")
  if (!icon) throw new Error("DMG packaging requires the configured ICNS icon")
  const volumeIcon = path.resolve(input.configurationDirectory, icon)
  const arch = overlayBundleArchitecture(`darwin-${input.arch}`).mac
  const image = path.join(input.outputDirectory, `${config.productName}_${config.version}_${arch}.dmg`)
  const app = `${config.productName}.app`
  const args = [
    "--volname",
    config.productName,
    "--icon",
    app,
    String(appPosition.x),
    String(appPosition.y),
    "--app-drop-link",
    String(applicationFolderPosition.x),
    String(applicationFolderPosition.y),
    "--window-size",
    String(windowSize.width),
    String(windowSize.height),
    "--hide-extension",
    app,
    "--volicon",
    volumeIcon,
    ...(input.ci ? ["--skip-jenkins"] : []),
    image,
    input.source,
  ]
  return { executable: "create-dmg", args, image, app, volumeIcon }
}

async function verifyApplication(shell: $, app: string, configuration: DmgConfiguration, arch: OverlayArtifactArch) {
  const policy = macOSPolicy(arch)
  await shell`codesign --verify --deep --strict --all-architectures ${app}`
  const plist = path.join(app, "Contents", "Info.plist")
  const read = async (key: string) => (await shell`plutil -extract ${key} raw -o - ${plist}`.text()).trim()
  const version = await read("CFBundleShortVersionString")
  if (version !== configuration.version)
    throw new Error(`${app} version mismatch: ${version}; expected ${configuration.version}`)
  const minimum = await read("LSMinimumSystemVersion")
  if (minimum !== policy.minimumSystemVersion || minimum !== configuration.bundle.macOS.minimumSystemVersion)
    throw new Error(`${app} minimum macOS version mismatch: ${minimum}; expected ${policy.minimumSystemVersion}`)
  const executable = await read("CFBundleExecutable")
  const main = path.join(app, "Contents", "MacOS", executable)
  const images = await discoverArtifactBinaryPaths(app)
  if (path.basename(executable) !== executable || !images.includes(main))
    throw new Error(`Missing main Mach-O executable in ${app}: ${executable}`)
  for (const file of images) await verifyMachO(shell, file, policy, { mainExecutable: file === main })
}

/** One DMG producer; Tauri remains the app and signed updater-archive owner. */
export async function prepareDmgBundler() {
  if (process.platform !== "darwin") throw new Error("DMG packaging requires its native macOS host")
  const shell = macOSToolShell()
  const version = requireCreateDmgVersion(await shell`create-dmg --pure-version`.text())
  console.log(`[package] create-dmg ${version}`)
  return async (input: {
    configuration: DmgConfiguration
    arch: OverlayArtifactArch
    configurationDirectory: string
    release: string
  }) => {
    const output = path.join(input.release, "bundle", "dmg")
    await fs.mkdir(output, { recursive: true })
    const source = await fs.mkdtemp(path.join(output, "source-"))
    const mount = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-dmg-verify-"))
    const command = dmgCommand({ ...input, source, outputDirectory: output, ci: process.env.CI === "true" })
    let mounted = false
    try {
      await fs.access(command.volumeIcon)
      const app = path.join(input.release, "bundle", "macos", command.app)
      const staged = path.join(source, command.app)
      await shell`ditto ${app} ${staged}`
      await verifyApplication(shell, staged, input.configuration, input.arch)
      await shell`${command.executable} ${command.args}`
      await shell`hdiutil verify ${command.image}`
      await shell`hdiutil attach -readonly -nobrowse -noautoopen -mountpoint ${mount} ${command.image}`
      mounted = true
      const installedApp = path.join(mount, command.app)
      await verifyApplication(shell, installedApp, input.configuration, input.arch)
      console.log(`[package] Mounted ${command.app} ${input.configuration.version} verified`)
      return command.image
    } finally {
      if (mounted) await shell`hdiutil detach ${mount}`
      await fs.rmdir(mount).catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
      if (path.dirname(source) !== output || !path.basename(source).startsWith("source-"))
        throw new Error("DMG staging directory escaped its owned output")
      await fs.rm(source, { recursive: true, force: true })
    }
  }
}
