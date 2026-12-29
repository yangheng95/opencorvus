import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"
import {
  DetectedBrowser,
  DetectedBrowserId,
  EXTENSION_NAME,
  EXTENSION_VERSION,
  ExtensionBundle,
  detectInstalledBrowsers,
  extensionAddresses,
  openInstalledBrowser,
} from "@/browser-use/extension-bundle"
import { BrowserRuntime } from "@/browser/runtime"
import { ExtensionTab } from "@/browser-use/extension-cdp"
import { BrowserExtensionRelay } from "@/browser-use/extension-relay"
import { BrowserModeSchema } from "@/browser-use/protocol"
import { Config } from "@/config/config"
import { updateGlobalConfigPatch, updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Flag } from "@/flag/flag"
import { Filesystem } from "@/util/filesystem"
import { isDesktopOrigin } from "../cors"
import { badRequestBody, errors } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { validateEmptyOptionalJsonBody, validator } from "../validator"

const NativeRemoteDebuggingBrowser = z
  .strictObject({
    id: z.enum(["chrome", "edge", "brave", "chromium"]),
    name: z.string(),
    inspectUrl: z.string(),
    port: z.number().int().positive(),
  })
  .meta({ ref: "BrowserNativeRemoteDebuggingBrowser" })

const NativeRemoteDebuggingStatus = z
  .strictObject({
    available: z.boolean(),
    activeBrowser: NativeRemoteDebuggingBrowser.nullable(),
    browsers: NativeRemoteDebuggingBrowser.array(),
    profiles: z.array(z.strictObject({
      id: NativeRemoteDebuggingBrowser.shape.id,
      reason: z.enum(["profile_absent", "profile_unreadable", "profile_invalid", "stale_endpoint", "reachable"]),
    })),
  })
  .meta({ ref: "BrowserNativeRemoteDebuggingStatus" })

const Status = z
  .strictObject({
    installed: z.boolean(),
    portSync: z.enum(["pending", "synced", "mismatch", "superseded", "failed", "not_installed", "unpaired"]),
    installDir: z.string(),
    extensionVersion: z.string(),
    connected: z.boolean(),
    paused: z.boolean(),
    browserName: z.string().nullable(),
    userAgent: z.string().nullable(),
    connectedAt: z.number().nullable(),
    tabCount: z.number(),
    attachedTabCount: z.number(),
    tabs: ExtensionTab.array(),
    relayUrl: z.string(),
    storeUrl: z.string().nullable(),
    currentMode: BrowserModeSchema,
    extensionState: z.enum(["connected", "disconnected", "paused"]),
    detectedBrowsers: DetectedBrowser.array(),
    nativeRemoteDebugging: NativeRemoteDebuggingStatus,
  })
  .meta({ ref: "BrowserExtensionStatus" })

async function status(relay: BrowserExtensionRelay) {
  const [config, installed, detectedBrowsers, nativeRemoteDebugging] = await Promise.all([
    Config.getGlobal(),
    ExtensionBundle.installed(),
    detectInstalledBrowsers(),
    BrowserRuntime.discoverNativeRemoteDebugging(),
  ])
  const current = relay.status(config.browser)
  const store = Flag.OPENCORVUS_BROWSER_EXTENSION_STORE_URL
  const installDir = installed ? Filesystem.normalizePath(relay.bundle.installDir) : relay.bundle.installDir
  const publicNativeBrowsers = nativeRemoteDebugging.browsers.map(({ id, name, inspectUrl, port }) => ({
    id,
    name,
    inspectUrl,
    port,
  }))
  return Status.parse({
    ...current,
    extensionVersion: current.extensionVersion ?? EXTENSION_VERSION,
    installed,
    portSync: await relay.portSyncStatus(),
    installDir,
    relayUrl: extensionAddresses(relay.port).relayUrl,
    storeUrl: store && URL.canParse(store) && new URL(store).protocol === "https:" ? store : null,
    currentMode: config.browser?.mode ?? "isolated",
    extensionState: !current.connected ? "disconnected" : current.paused ? "paused" : "connected",
    detectedBrowsers,
    nativeRemoteDebugging: {
      available: publicNativeBrowsers.length > 0,
      activeBrowser: publicNativeBrowsers[0] ?? null,
      browsers: publicNativeBrowsers,
      profiles: nativeRemoteDebugging.profiles,
    },
  })
}

const statusResponses = {
  200: {
    description: "Local installation, pairing and tab status",
    content: { "application/json": { schema: resolver(Status) } },
  },
  ...errors(400, 500),
}

export function BrowserExtensionRoutes() {
  return new Hono<{ Bindings: { extensionRelay: BrowserExtensionRelay } }>()
    .use("*", async (c, next) => {
      c.header("Cache-Control", "no-store")
      const origin = c.req.header("origin")
      const desktop = isDesktopOrigin(origin)
      if (
        !c.env?.extensionRelay ||
        (origin && !desktop && origin !== new URL(c.req.url).origin) ||
        (!desktop && c.req.header("sec-fetch-site") === "cross-site")
      ) {
        return c.json(badRequestBody("Use the local OpenCorvus listener to manage the browser extension."), 400)
      }
      return next()
    })
    .get(
      "/status",
      describeRoute({
        summary: "Read local browser extension status",
        operationId: "global.browserExtension.status",
        responses: statusResponses,
      }),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await c.env.extensionRelay.bundle.exclusive(() => status(c.env.extensionRelay))),
    )
    .post(
      "/install",
      describeRoute({
        summary: "Install the pre-paired browser extension files",
        operationId: "global.browserExtension.install",
        description:
          "Write the unpacked extension and enable extension mode unless enableMode is false. Load the directory in Chrome or Edge.",
        responses: statusResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "json",
        z.strictObject({ enableMode: z.boolean().optional(), rotateToken: z.boolean().optional() }).optional(),
      ),
      async (c) => {
        const relay = c.env.extensionRelay
        const { enableMode = true, rotateToken } = c.req.valid("json") ?? {}
        return relay.bundle.exclusive(async () => {
          await relay.bundle.pair(rotateToken, true)
          if (rotateToken) BrowserExtensionRelay.unpair()
          if (enableMode) await updateGlobalConfigPatch({ browser: { mode: "extension" } })
          return c.json(await status(relay))
        })
      },
    )
    .post(
      "/uninstall",
      describeRoute({
        summary: "Disconnect and remove the unpacked browser extension",
        operationId: "global.browserExtension.uninstall",
        description: "Revoke local pairing and reset extension mode to isolated unless resetMode is false.",
        responses: statusResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator("json", z.strictObject({ resetMode: z.boolean().optional() }).optional()),
      async (c) => {
        const relay = c.env.extensionRelay
        return relay.bundle.exclusive(async () => {
          await relay.uninstall(async () => {
            if (c.req.valid("json")?.resetMode === false || (await Config.getGlobal()).browser?.mode !== "extension") return
            await updateGlobalConfigPatchAtomic((config) =>
              config.browser?.mode === "extension" ? { browser: { mode: "isolated" } } : {},
            )
          })
          return c.json(await status(relay))
        })
      },
    )
    .post(
      "/reveal",
      describeRoute({
        summary: "Show the unpacked extension in the local file manager",
        operationId: "global.browserExtension.reveal",
        responses: {
          200: {
            description: "File manager launched",
            content: { "application/json": { schema: resolver(z.strictObject({ opened: z.literal(true) })) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        if (!(await c.env.extensionRelay.bundle.reveal()))
          return c.json(badRequestBody("Install the browser extension first."), 400)
        return c.json({ opened: true as const })
      },
    )
    .post(
      "/open-browser",
      describeRoute({
        summary: "Launch or focus a local Chromium browser for extension setup",
        operationId: "global.browserExtension.openBrowser",
        responses: {
          200: {
            description: "Supported browser launched",
            content: {
              "application/json": {
                schema: resolver(z.strictObject({ opened: z.literal(true), browser: DetectedBrowser })),
              },
            },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", z.strictObject({ browser: DetectedBrowserId.optional() }).optional()),
      async (c) => {
        const browser = await openInstalledBrowser(c.req.valid("json")?.browser)
        if (!browser) return c.json(badRequestBody("No supported Chromium browser was found on this machine."), 400)
        return c.json({ opened: true as const, browser })
      },
    )
    .post(
      "/pairing-token",
      describeRoute({
        summary: "Read or rotate the local browser pairing token",
        operationId: "global.browserExtension.pairingToken",
        responses: {
          200: {
            description: "Private pairing settings",
            content: {
              "application/json": {
                schema: resolver(z.strictObject({ relayUrl: z.string(), token: z.string() })),
              },
            },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", z.strictObject({ rotate: z.boolean().optional() }).optional()),
      async (c) => {
        const { bundle } = c.env.extensionRelay
        return bundle.exclusive(async () => {
          const rotate = c.req.valid("json")?.rotate
          const pairing = await bundle.pair(rotate)
          if (rotate) BrowserExtensionRelay.unpair()
          return c.json(pairing)
        })
      },
    )
    .get(
      "/download",
      describeRoute({
        summary: "Download the private pre-paired browser extension ZIP",
        operationId: "global.browserExtension.download",
        responses: {
          200: {
            description: "ZIP archive with local pairing settings",
            content: { "application/zip": { schema: resolver(z.string()) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { bundle } = c.env.extensionRelay
        const bytes = await bundle.exclusive(() => bundle.download())
        return c.body(bytes, 200, {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${EXTENSION_NAME}.zip"`,
        })
      },
    )
}
