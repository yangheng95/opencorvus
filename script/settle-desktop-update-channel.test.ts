import { describe, expect, test } from "bun:test"
import {
  parseDesktopChannelReleaseAuthority,
  settleDesktopUpdateChannels,
  type DesktopChannelAuthority,
} from "./settle-desktop-update-channel"

const repository = "owner/repository"

function candidate(version: string): string {
  return `${JSON.stringify(
    {
      version,
      notes: "Signed desktop update",
      pub_date: "2026-08-29T00:00:00.000Z",
      platforms: Object.fromEntries(
        Object.entries({
          "linux-x86_64": "amd64.AppImage",
          "linux-aarch64": "aarch64.AppImage",
          "darwin-x86_64": "x64.app.tar.gz",
          "darwin-aarch64": "aarch64.app.tar.gz",
          "windows-x86_64": "x64-setup.exe",
        }).map(([target, suffix]) => [
          target,
          {
            url: `https://github.com/${repository}/releases/download/v${version}/OpenCorvus_${version}_${suffix}`,
            signature: "trusted-signature",
          },
        ]),
      ),
    },
    null,
    2,
  )}\n`
}

class MemoryChannel implements DesktopChannelAuthority {
  current?: string
  ensured = false
  failAfterUpload = false

  async readManifest(): Promise<string | undefined> {
    return this.current
  }

  async ensureRelease(): Promise<void> {
    this.ensured = true
  }

  async uploadManifest(content: string): Promise<void> {
    this.current = content
    if (this.failAfterUpload) {
      this.failAfterUpload = false
      throw new Error("connection closed after upload")
    }
  }
}

function feeds(stable?: string, beta?: string) {
  const channels = { stable: new MemoryChannel(), beta: new MemoryChannel() }
  if (stable) channels.stable.current = candidate(stable)
  if (beta) channels.beta.current = candidate(beta)
  return channels
}

function publish(channels: ReturnType<typeof feeds>, version: string, text = candidate(version)) {
  return settleDesktopUpdateChannels({ version, repository, candidate: text }, channels)
}

describe("desktop update channel settlement", () => {
  test("promotes the public 0.3.6 manifest to clients still on 0.3.1-beta and confirms a repeat", async () => {
    const channels = feeds("0.3.6", "0.3.1-beta")
    await expect(publish(channels, "0.3.6")).resolves.toEqual([
      { kind: "current", version: "0.3.6", channel: "stable" },
      { kind: "promoted", version: "0.3.6", channel: "beta" },
    ])
    expect(channels.beta.current).toBe(candidate("0.3.6"))
    await expect(publish(channels, "0.3.6")).resolves.toEqual([
      { kind: "current", version: "0.3.6", channel: "stable" },
      { kind: "current", version: "0.3.6", channel: "beta" },
    ])
  })

  test("a higher beta advances its own feed and the matching final release advances both", async () => {
    const channels = feeds("0.3.6", "0.3.6")
    await expect(publish(channels, "0.3.7-beta")).resolves.toEqual([
      { kind: "promoted", version: "0.3.7-beta", channel: "beta" },
    ])
    expect(channels.stable.current).toBe(candidate("0.3.6"))
    expect(channels.beta.current).toBe(candidate("0.3.7-beta"))
    await expect(publish(channels, "0.3.7")).resolves.toEqual([
      { kind: "promoted", version: "0.3.7", channel: "stable" },
      { kind: "promoted", version: "0.3.7", channel: "beta" },
    ])
    expect(channels.stable.current).toBe(candidate("0.3.7"))
    expect(channels.beta.current).toBe(candidate("0.3.7"))
    await expect(publish(channels, "0.3.7-beta")).resolves.toEqual([
      { kind: "superseded", version: "0.3.7", channel: "beta" },
    ])
  })

  test("a newer beta wins in either publication order while the stable channel advances", async () => {
    for (const order of [["0.3.10-beta", "0.3.9"], ["0.3.9", "0.3.10-beta"]]) {
      const channels = feeds()
      for (const version of order) await publish(channels, version)
      await publish(channels, "0.3.8-beta")
      await publish(channels, "0.3.8")
      expect(channels.stable.ensured).toBe(true)
      expect(channels.beta.ensured).toBe(true)
      expect(channels.stable.current).toBe(candidate("0.3.9"))
      expect(channels.beta.current).toBe(candidate("0.3.10-beta"))
    }
  })

  test("a delayed beta repairs an interrupted promotion from the stable pointer", async () => {
    const channels = feeds("0.3.5", "0.3.1-beta")
    channels.stable.failAfterUpload = true
    await expect(publish(channels, "0.3.6")).rejects.toThrow("connection closed after upload")
    expect(channels.stable.current).toBe(candidate("0.3.6"))
    await expect(publish(channels, "0.3.4-beta")).resolves.toEqual([
      { kind: "promoted", version: "0.3.6", channel: "beta" },
    ])
    expect(channels.beta.current).toBe(channels.stable.current)
  })

  test("a retry repairs the missing beta asset after a stable upload", async () => {
    const channels = feeds("0.3.6")
    await expect(publish(channels, "0.3.6")).resolves.toEqual([
      { kind: "current", version: "0.3.6", channel: "stable" },
      { kind: "promoted", version: "0.3.6", channel: "beta" },
    ])
    expect(channels.beta.current).toBe(candidate("0.3.6"))
  })

  test("an unconfirmed second upload reports the affected channel and can be resumed", async () => {
    const channels = feeds("0.3.5", "0.3.1-beta")
    const upload = channels.beta.uploadManifest
    channels.beta.uploadManifest = async () => {
      channels.beta.current = candidate("0.3.5")
    }
    await expect(publish(channels, "0.3.6")).rejects.toMatchObject({
      code: "desktop_channel_unsettled",
      message: "Desktop beta channel did not settle on 0.3.6",
    })
    expect(channels.stable.current).toBe(candidate("0.3.6"))
    channels.beta.uploadManifest = upload
    await expect(publish(channels, "0.3.6")).resolves.toEqual([
      { kind: "current", version: "0.3.6", channel: "stable" },
      { kind: "promoted", version: "0.3.6", channel: "beta" },
    ])
  })

  test("resumes an uncertain upload from canonical same-version channel state", async () => {
    const channels = feeds()
    channels.beta.failAfterUpload = true
    await expect(publish(channels, "0.0.57-beta")).rejects.toThrow("connection closed after upload")
    await expect(publish(channels, "0.0.57-beta")).resolves.toEqual([
      { kind: "current", version: "0.0.57-beta", channel: "beta" },
    ])
  })

  test("a candidate must match the publishing version", async () => {
    await expect(publish(feeds(), "0.3.6", candidate("0.3.6-beta"))).rejects.toMatchObject({
      code: "desktop_channel_invalid_manifest",
    })
  })

  test.each([
    ["empty current asset", ""],
    ["missing platform contract", JSON.stringify({ version: "999.0.0" })],
    [
      "invalid current version",
      JSON.stringify({
        version: "not-semver",
        notes: "Signed desktop update",
        pub_date: "2026-08-29T00:00:00.000Z",
        platforms: {
          "linux-x86_64": { url: "https://example.com/update.tar.gz", signature: "signature" },
        },
      }),
    ],
  ])("maps %s to the exact invalid-manifest terminal contract", async (_name, current) => {
    const channels = feeds()
    channels.beta.current = current
    await expect(publish(channels, "0.0.57-beta")).rejects.toMatchObject({ code: "desktop_channel_invalid_manifest" })
  })

  test("rejects a corrupt candidate before acquiring channel publication authority", async () => {
    await expect(publish(feeds(), "0.0.57-beta", JSON.stringify({ version: "0.0.57-beta" }))).rejects.toMatchObject({
      code: "desktop_channel_invalid_manifest",
    })
  })

  test.each([
    [
      "unknown target",
      {
        version: "999.0.0",
        notes: "Signed desktop update",
        pub_date: "2026-08-29T00:00:00.000Z",
        platforms: {
          evil: {
            url: `https://github.com/${repository}/releases/download/v999.0.0/OpenCorvus_999.0.0_amd64.AppImage`,
            signature: "signature",
          },
        },
      },
    ],
    [
      "foreign asset host",
      {
        version: "999.0.0",
        notes: "Signed desktop update",
        pub_date: "2026-08-29T00:00:00.000Z",
        platforms: {
          "linux-x86_64": { url: "https://example.com/OpenCorvus_999.0.0_amd64.AppImage", signature: "signature" },
        },
      },
    ],
    [
      "wrong immutable version asset",
      {
        version: "999.0.0",
        notes: "Signed desktop update",
        pub_date: "2026-08-29T00:00:00.000Z",
        platforms: {
          "linux-x86_64": {
            url: `https://github.com/${repository}/releases/download/v998.0.0/OpenCorvus_998.0.0_amd64.AppImage`,
            signature: "signature",
          },
        },
      },
    ],
  ])("rejects a high-version %s instead of suppressing the real updater", async (_name, current) => {
    const channels = feeds()
    channels.beta.current = JSON.stringify(current)
    await expect(publish(channels, "0.0.57-beta")).rejects.toMatchObject({ code: "desktop_channel_invalid_manifest" })
  })

  test("rejects a mutable channel Release that is not a prerelease authority", () => {
    expect(() =>
      parseDesktopChannelReleaseAuthority("desktop-update-beta", {
        tag_name: "desktop-update-beta",
        draft: false,
        prerelease: false,
        assets: [],
      }),
    ).toThrow(expect.objectContaining({ code: "desktop_channel_api_failure" }))
  })
})

test.each([
  ["trusted-signature", "changed-signature"],
  ["Signed desktop update", "Rewritten notes"],
])("same-version mutations report publication conflict for %s", async (from, to) => {
  const version = "1.2.3-beta"
  const channels = feeds("1.2.2", version)
  await expect(publish(channels, version, candidate(version).replace(from, to))).rejects.toMatchObject({
    code: "desktop_channel_version_conflict",
  })
  expect(channels.beta.current).toBe(candidate(version))
})

test("a conflicting stable manifest on the beta feed preserves the last confirmed stable release", async () => {
  const channels = feeds("0.3.5", "0.3.6")
  channels.beta.current = candidate("0.3.6").replace("trusted-signature", "changed-signature")
  await expect(publish(channels, "0.3.6")).rejects.toMatchObject({ code: "desktop_channel_version_conflict" })
  expect(channels.stable.current).toBe(candidate("0.3.5"))
})

test("an existing stable pointer carrying a beta document reports a channel manifest error", async () => {
  const channels = feeds("9.1.0-beta")
  await expect(publish(channels, "1.2.3")).rejects.toMatchObject({ code: "desktop_channel_invalid_manifest" })
})
