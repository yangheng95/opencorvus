import { SharedSession } from "../src/shared-session"
import { describe, expect, mock, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ChannelAdapter } from "../src/adapter"
import { sdkMock } from "./sdk-mock"

mock.module("@opencorvus-ai/sdk", () => sdkMock)

const { ChannelRuntime } = await import("../src/core")

function adapter(sent: string[] = []): ChannelAdapter {
  return {
    platform: "slack",
    start: async () => {},
    stop: async () => {},
    sendMessage: async (_channel, _thread, text) => {
      sent.push(text)
      return { receipt: "accepted" }
    },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
    onMessage: () => {},
  }
}

async function tempDir() {
  return mkdtemp(path.join(os.tmpdir(), "opencorvus-channel-runtime-"))
}

describe("shared mirror session ownership", () => {
  test("reopens the project-owned shared mirror from its canonical file", async () => {
    const dir = await tempDir()
    try {
      const sharedFile = path.join(dir, "shared.json")
      const session = new SharedSession({ directory: dir, sharedFile }, new AbortController().signal)
      await session.publish("session_mirror")
      const reopened = new SharedSession({ directory: dir, sharedFile }, new AbortController().signal)
      expect(await reopened.load()).toBe("session_mirror")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("atomic shared-session publication never exposes partial JSON to concurrent readers", async () => {
    const dir = await tempDir()
    try {
      const sharedFile = path.join(dir, "shared-session.json")
      await writeFile(sharedFile, '{"session_id":"seed","updated_at":0}\n')
      const core = new SharedSession({ directory: dir, sharedFile }, new AbortController().signal)
      let writing = true
      let invalidReads = 0
      let reads = 0
      const reader = (async () => {
        while (writing) {
          const value = await readFile(sharedFile, "utf8")
          reads += 1
          try {
            const parsed = JSON.parse(value) as { session_id?: unknown }
            if (typeof parsed.session_id !== "string" || !parsed.session_id) invalidReads += 1
          } catch {
            invalidReads += 1
          }
        }
      })()

      await Promise.all(Array.from({ length: 100 }, (_, index) => core.publish(`shared_atomic_${index}`)))
      writing = false
      await reader

      expect(reads).toBeGreaterThan(0)
      expect(invalidReads).toBe(0)
      expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("failed atomic publication preserves the canonical target and removes temporary files", async () => {
    const dir = await tempDir()
    try {
      const sharedFile = path.join(dir, "shared-session.json")
      await mkdir(sharedFile)
      await writeFile(path.join(sharedFile, "owner"), "canonical")
      const core = new SharedSession({ directory: dir, sharedFile }, new AbortController().signal)

      await expect(core.publish("unpublished")).rejects.toThrow()

      expect(await readFile(path.join(sharedFile, "owner"), "utf8")).toBe("canonical")
      expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("start rejects corrupt shared session file before starting adapters", async () => {
    const dir = await tempDir()
    try {
      const sharedFile = path.join(dir, "shared-session.json")
      await writeFile(sharedFile, "{")
      let started = 0
      const a = {
        ...adapter(),
        start: async () => {
          started += 1
        },
      }
      const core = new ChannelRuntime({
        baseUrl: "http://127.0.0.1:17777",
        directory: dir,
        sharedMode: true,
        sharedFile,
      })
      core.register(a)

      await expect(core.start()).rejects.toThrow("Invalid shared session file JSON")
      expect(started).toBe(0)
      expect((core as unknown as { running: boolean }).running).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
