import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BlobReader, BlobWriter, Uint8ArrayReader, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { MissionSkillRuntime } from "@/mission-skill/runtime"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { CapabilityRefCodec, capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { readZipEntryBounded } from "@/util/bounded-zip"
import { Ripgrep } from "@/file/ripgrep"
import { codePointLength, extractTitle, MAX_CONTENT_LENGTH, validateContent } from "@/quicknote/text-processor"
import { parseValidMimeType, sameMimeIdentity } from "@/storage/attachment-names"
import { PermissionRuleStringSchema } from "@/permission/mode"
import { DeclarativeHookEntrySchema } from "@/hooks/matcher"
import { Auth } from "@/auth"
import { ConversationEventPageQuery } from "@/server/routes/task-history"
import { resolveChannel, parseGoogleChatServiceAccountJson } from "@opencorvus-ai/channel-config"
import { Config } from "@/config/config"

async function makeTempDir(prefix: string) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

describe("Round 6 Astra backend remediation positive contracts", () => {
  test("R-01: MissionSkillRuntime enforces global skill_policy deny for both resolve and harnessGrants", async () => {
    const runtime = {
      options: {},
      tools: AgentToolPool.assignment("mission"),
      permission: [{ permission: "*", pattern: "*", action: "allow" as const }],
    }
    const deniedSkill = {
      name: "astra-denied-mission-skill",
      description: "Denied by global skill_policy",
      location: "/tmp/astra-denied/SKILL.md",
      content: "# Denied",
      source: "project" as const,
      priority: 0,
      builtin: false,
      aliases: [],
      required_tools: [],
      platforms: [],
    }
    const allowedSkill = {
      name: "astra-allowed-mission-skill",
      description: "Allowed by default",
      location: "/tmp/astra-allowed/SKILL.md",
      content: "# Allowed",
      source: "project" as const,
      priority: 0,
      builtin: false,
      aliases: [],
      required_tools: [],
      platforms: [],
    }
    const catalog = {
      skills: [deniedSkill, allowedSkill],
      issues: [],
      revision: "rev-r6-test",
    }

    const surface = await MissionSkillRuntime.resolve({
      agentID: "mission",
      sessionKind: "mission",
      runtime,
      scope: "session",
      catalog,
      skillPolicy: { "astra-denied-mission-skill": "deny" },
    })
    const deniedRow = surface.skills.find((item) => item.name === "astra-denied-mission-skill")
    const allowedRow = surface.skills.find((item) => item.name === "astra-allowed-mission-skill")
    expect(deniedRow?.enabled).toBe(false)
    expect(deniedRow?.reason).toBe("permission_denied")
    expect(allowedRow?.enabled).toBe(true)

    const baseGrants = MissionSkillRuntime.bindEligibility(
      createHarnessGrantSet({
        context: { kind: "mission" },
        owner_revision: "rev",
        grants: [
          {
            ref: capabilityRef({
              kind: "mission_skill",
              source: "project",
              owner_ref: "mission-skill-registry",
              local_ref: "astra-denied-mission-skill",
            }),
            access: "discover_execute",
          },
          {
            ref: capabilityRef({
              kind: "mission_skill",
              source: "project",
              owner_ref: "mission-skill-registry",
              local_ref: "astra-allowed-mission-skill",
            }),
            access: "discover_execute",
          },
        ],
      }),
      surface,
    )
    const accessByRef = new Map(baseGrants.grants.map((grant) => [CapabilityRefCodec.encode(grant.ref), grant.access]))
    expect(accessByRef.get(CapabilityRefCodec.encode(MissionSkillRuntime.skillRef(deniedSkill)))).toBe("discover")
    expect(accessByRef.get(CapabilityRefCodec.encode(MissionSkillRuntime.skillRef(allowedSkill)))).toBe("discover_execute")
  })

  test("R-02: readZipEntryBounded enables CRC-32 signature validation and rejects corrupted entries", async () => {
    const writer = new ZipWriter(new BlobWriter("application/zip"))
    await writer.add("pkg/README.md", new BlobReader(new Blob(["# Invoice Ledger Reconciliation\n"])), { level: 0 })
    const zipBlob = await writer.close()
    const validBytes = new Uint8Array(await zipBlob.arrayBuffer())

    // Valid archive passes CRC-32 verification
    const validReader = new ZipReader(new Uint8ArrayReader(validBytes))
    try {
      const [entry] = await validReader.getEntries()
      const data = await readZipEntryBounded({
        entry: entry!,
        name: "pkg/README.md",
        entryLimit: 4096,
        addExpandedBytes: () => {},
      })
      expect(data.toString("utf8")).toBe("# Invoice Ledger Reconciliation\n")
    } finally {
      await validReader.close()
    }

    // Corrupt a single payload byte ('I' -> 'Q') without updating CRC-32
    const corrupted = new Uint8Array(validBytes)
    const needle = Buffer.from("# Invoice")
    const offset = Buffer.from(corrupted).indexOf(needle)
    expect(offset).toBeGreaterThan(0)
    corrupted[offset + 2] = "Q".charCodeAt(0)

    const corruptReader = new ZipReader(new Uint8ArrayReader(corrupted))
    try {
      const [entry] = await corruptReader.getEntries()
      await expect(
        readZipEntryBounded({
          entry: entry!,
          name: "pkg/README.md",
          entryLimit: 4096,
          addExpandedBytes: () => {},
        }),
      ).rejects.toThrow(/signature|crc|corrupt|invalid/i)
    } finally {
      await corruptReader.close()
    }
  })

  test("Q-01 & S-01 & S-02: Ripgrep.searchHost returns [] for empty/zero-candidate scopes and keeps literal path scopes isolated from glob metacharacters", async () => {
    const root = await makeTempDir("oc-r6-search-")
    try {
      // Empty directory search returns [] instead of throwing code 2 error
      const emptyHits = await Ripgrep.searchHost({ cwd: root, pattern: "BoundaryToken", fixedStrings: true })
      expect(emptyHits).toEqual([])

      // Create sibling literal directories lab[1] and lab1, plus docs,lab1
      await fs.mkdir(path.join(root, "lab[1]"), { recursive: true })
      await fs.mkdir(path.join(root, "lab1"), { recursive: true })
      await fs.mkdir(path.join(root, "docs,lab1"), { recursive: true })
      await fs.writeFile(path.join(root, "lab[1]", "scope.txt"), "BoundaryToken belongs to lab[1]\n")
      await fs.writeFile(path.join(root, "lab1", "scope.txt"), "BoundaryToken belongs to lab1\n")
      await fs.writeFile(path.join(root, "docs,lab1", "scope.txt"), "BoundaryToken belongs to docs,lab1\n")

      // Zero-candidate glob returns [] instead of throwing
      const zeroGlobHits = await Ripgrep.searchHost({
        cwd: root,
        pattern: "BoundaryToken",
        glob: ["**/*.nomatch_r6"],
        fixedStrings: true,
      })
      expect(zeroGlobHits).toEqual([])

      // Literal path scope "lab[1]" matches ONLY lab[1]/scope.txt, NOT sibling lab1/scope.txt
      const bracketHits = await Ripgrep.searchHost({
        cwd: root,
        pattern: "BoundaryToken",
        path: "lab[1]",
        fixedStrings: true,
      })
      expect(bracketHits.map((item) => item.path.text.replace(/\\/g, "/"))).toEqual(["lab[1]/scope.txt"])

      // Literal path scope "docs,lab1" matches ONLY docs,lab1/scope.txt
      const commaHits = await Ripgrep.searchHost({
        cwd: root,
        pattern: "BoundaryToken",
        path: "docs,lab1",
        fixedStrings: true,
      })
      expect(commaHits.map((item) => item.path.text.replace(/\\/g, "/"))).toEqual(["docs,lab1/scope.txt"])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test("Q-03: Quicknote validates and slices strictly by Unicode code points", () => {
    const exactLimit = "🙂".repeat(MAX_CONTENT_LENGTH)
    const overLimit = "🙂".repeat(MAX_CONTENT_LENGTH + 1)
    expect(codePointLength(exactLimit)).toBe(MAX_CONTENT_LENGTH)
    expect(validateContent(exactLimit)).toBe(true)
    expect(validateContent(overLimit)).toBe(false)
    expect(extractTitle("🙂".repeat(20))).toBe("🙂".repeat(15))
  })

  test("Q-05 & Q-06: Attachment MIME validation rejects invalid syntax and normalizes type/subtype casing", () => {
    expect(parseValidMimeType("invalid")).toBeUndefined()
    expect(parseValidMimeType("badtype")).toBeUndefined()
    expect(parseValidMimeType("text/plain;")).toBeUndefined()
    expect(parseValidMimeType("TEXT/PLAIN")).toBe("text/plain")
    expect(parseValidMimeType("Text/Plain; CHARSET=UTF-8")).toBe("text/plain; charset=UTF-8")
    expect(sameMimeIdentity("text/plain", "TEXT/PLAIN")).toBe(true)
    expect(sameMimeIdentity("text/plain", "text/html")).toBe(false)
  })

  test("R-05 & R-11: Permission rules and Hook matchers reject invalid/blank entries at config validation boundaries", () => {
    expect(PermissionRuleStringSchema.safeParse("Read(docs/**)").success).toBe(true)
    expect(PermissionRuleStringSchema.safeParse("Bash").success).toBe(true)
    expect(PermissionRuleStringSchema.safeParse("Read(").success).toBe(false)
    expect(PermissionRuleStringSchema.safeParse("   ").success).toBe(false)
    expect(PermissionRuleStringSchema.safeParse("Read)").success).toBe(false)

    expect(
      Config.Info.safeParse({
        permission_rules: { deny: ["Read("] },
      }).success,
    ).toBe(false)
    expect(
      Config.Info.safeParse({
        permission_rules: { deny: ["Read(docs/**)"] },
      }).success,
    ).toBe(true)

    expect(DeclarativeHookEntrySchema.safeParse({ matcher: "   ", command: "exit 0" }).success).toBe(false)
    expect(DeclarativeHookEntrySchema.safeParse({ matcher: "*", command: "exit 0" }).success).toBe(true)
    expect(DeclarativeHookEntrySchema.safeParse({ command: "exit 0" }).success).toBe(true)
  })

  test("R-07 & R-14: Auth.Api rejects blank keys and ConversationEventPageQuery requires strict decimal limit", () => {
    expect(Auth.Api.safeParse({ type: "api", key: "" }).success).toBe(false)
    expect(Auth.Api.safeParse({ type: "api", key: "   " }).success).toBe(false)
    expect(Auth.Api.safeParse({ type: "api", key: "sk-valid" }).success).toBe(true)

    expect(ConversationEventPageQuery.safeParse({ limit: "0x2" }).success).toBe(false)
    expect(ConversationEventPageQuery.safeParse({ limit: "1e1" }).success).toBe(false)
    expect(ConversationEventPageQuery.safeParse({ limit: "2.0" }).success).toBe(false)
    expect(ConversationEventPageQuery.safeParse({ limit: "25" }).success).toBe(true)
  })

  test("R-16: Google Chat catalog validation shares service account JSON structure check with adapter", () => {
    const emptyObj = resolveChannel(
      "googlechat",
      {
        serviceAccount: "{}",
        authAudience: "https://example.com/googlechat",
        webhookHost: "127.0.0.1",
        webhookPort: "0",
      },
      {},
    )
    expect(emptyObj.status).toBe("partial")
    expect(emptyObj.diagnostic?.code).toBe("invalid_configuration")
    expect(() => parseGoogleChatServiceAccountJson("{}")).toThrow(/invalid/i)

    const validJson = JSON.stringify({
      client_email: "bot@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n",
    })
    const configured = resolveChannel(
      "googlechat",
      {
        serviceAccount: validJson,
        authAudience: "https://example.com/googlechat",
        webhookHost: "127.0.0.1",
        webhookPort: "0",
      },
      {},
    )
    expect(configured.status).toBe("configured")
    expect(configured.diagnostic).toBeUndefined()
    expect(parseGoogleChatServiceAccountJson(validJson).client_email).toBe("bot@example.iam.gserviceaccount.com")
  })
})
