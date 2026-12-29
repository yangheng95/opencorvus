import { describe, expect, test } from "bun:test"
import path from "node:path"
import { ChannelIngressInput } from "../src/channel/ingress/schema"
import { validateChannelDestination } from "@opencorvus-ai/channel-config"
import { parseFrontmatter } from "../src/util/frontmatter"
import { DefinitionFields } from "../src/skill/definition"
import { PermissionPolicyRules } from "../src/permission/policy-rules"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"

describe("Round 43 Wave 208 backend/channel-config/SDK Astra remediation contracts", () => {
  test("FQ-02: ChannelIngressInput rejects blank task_id with Zod validation error", () => {
    const parsed = ChannelIngressInput.safeParse({
      platform: "telegram",
      channel: "320",
      thread: "51",
      text: "reply OK.",
      request_id: "bound-1",
      allow_create: false,
      task_id: "",
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toContain("task_id")
    }
  })

  test("FQ-03: validateChannelDestination rejects whitespace-only channel for Mattermost and Slack", () => {
    const mm = validateChannelDestination({ platform: "mattermost", channel: "  ", thread: "fq-mm" })
    expect(mm).toEqual({ field: "channel", message: "Channel destination must not be blank" })
    const slack = validateChannelDestination({ platform: "slack", channel: " \t ", thread: "" })
    expect(slack).toEqual({ field: "channel", message: "Channel destination must not be blank" })
    const ok = validateChannelDestination({ platform: "mattermost", channel: "town-square", thread: "" })
    expect(ok).toBeUndefined()
  })

  test("FQ-04: parseFrontmatter preserves unquoted invalid calendar dates so DefinitionFields rejects 2030-02-30", () => {
    const raw = `---\nname: fq-pair\ndescription: audit\nexpires_at: 2030-02-30\n---\nVerify input.\n`
    const parsed = parseFrontmatter(raw)
    expect(parsed.data.expires_at).toBe("2030-02-30")
    const def = DefinitionFields.safeParse(parsed.data)
    expect(def.success).toBe(false)
  })

  test("FR-04: evaluatePermissionRules matches relative allow rule for legal two-dot directory name ..draft/x.md", async () => {
    const workspaceRoot = path.resolve("C:/tmp/fr04-workspace")
    const targetFile = path.join(workspaceRoot, "..draft", "x.md")
    const outcome = await PermissionPolicyRules.evaluatePermissionRules(
      {
        allow: ["Write(..draft/*.md)"],
        deny: [],
        ask: [],
      },
      {
        toolName: "write",
        args: { filePath: targetFile },
        workspaceRoot,
      },
    )
    expect(outcome.decision).toBe("allow")
  })

  test("FR-01: JS SDK preserves explicit x-opencorvus-directory header when directory query is blank", async () => {
    const recorded: Array<{ pathname: string; directory: string | null }> = []
    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:19155",
      directory: "C:/tmp/Alpha",
      fetch: (async (input: Request | URL | string) => {
        const req = input instanceof Request ? input : new Request(input)
        const url = new URL(req.url)
        recorded.push({ pathname: url.pathname, directory: url.searchParams.get("directory") })
        return new Response(JSON.stringify({ code: 200, data: { note_id: "nte_1", summary: "ok", revision: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }) as typeof fetch,
    })

    await client.quicknote.create({
      directory: "",
      "x-opencorvus-directory": "C:/tmp/Case & 茶 #3",
      createQuickNoteRequest: { content: "explicit FR unicode target" },
    })

    expect(recorded[0]).toEqual({
      pathname: "/api/v1/notes",
      directory: "C:/tmp/Case & 茶 #3",
    })
  })
})
