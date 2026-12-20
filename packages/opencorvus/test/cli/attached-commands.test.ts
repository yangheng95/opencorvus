import { afterEach, expect, spyOn, test } from "bun:test"
import yargs from "yargs"
import { MissionCommand } from "../../src/cli/cmd/mission"
import { TaskCommand } from "../../src/cli/cmd/task"
import { QuestionCommand } from "../../src/cli/cmd/question"
import { PermissionCommand } from "../../src/cli/cmd/permission"
import { LedgerCommand } from "../../src/cli/cmd/ledger"
import { UI } from "../../src/cli/ui"
import { Server } from "../../src/server/server"
import { Instance } from "../../src/project/instance"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

function cli() {
  return yargs()
    .exitProcess(false)
    .strict()
    .command(MissionCommand)
    .command(TaskCommand)
    .command(QuestionCommand)
    .command(PermissionCommand)
    .command(LedgerCommand)
}

const mutations = [
  {
    args: [
      "mission",
      "create",
      "--pillar",
      "code",
      "--title",
      "Draft",
      "--request",
      "Inspect",
      "--request-id",
      "draft-once",
    ],
    result: { missionID: "m1", productPillar: "code" },
  },
  { args: ["mission", "dispatch", "m1"], result: { missionID: "m1", sessionID: "s1" } },
  {
    args: ["mission", "send", "--pillar", "code", "--text", "Inspect"],
    result: { missionID: "m1", sessionID: "s1", created: true },
  },
  { args: ["mission", "abort", "m1", "--reason", "Done"], result: true },
  {
    args: ["task", "create", "--pillar", "code", "--expert-squad", "base", "--request", "Inspect"],
    result: { task_id: "t1", directory: "/srv/project" },
  },
  {
    args: ["task", "message", "t1", "--text", "Inspect", "--request-id", "inspect-once"],
    result: { wake_status: "accepted", message: "Operator message recorded and accepted for delivery." },
  },
  { args: ["task", "cancel", "t1", "--reason", "Done"], result: { taskID: "t1", status: "cancelling" } },
  { args: ["question", "reply", "q1", "--answers", '[["Use alpha, then beta"],["a,b"," c "]]'], result: true },
  { args: ["question", "reject", "q1"], result: true },
  {
    args: ["permission", "reply", "p1", "--decision", "deny"],
    result: { decision: "deny", request: { toolName: "write", id: "p1" } },
  },
  { args: ["permission", "revoke", "g1"], result: true },
]

for (const item of mutations) {
  test(`attached ${item.args.slice(0, 2).join(" ")} emits its HTTP receipt as JSON`, async () => {
    const bodies: unknown[] = []
    const directories: Array<string | null> = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        directories.push(new URL(request.url).searchParams.get("directory"))
        const body = await request.text()
        bodies.push(body ? JSON.parse(body) : null)
        return Response.json(item.result)
      },
    })
    const output: string[] = []
    const capture = spyOn(console, "log").mockImplementation((value) => {
      output.push(String(value))
    })
    try {
      await cli().parseAsync([...item.args, "--url", server.url.origin, "--dir", "/a/project", "--format", "json"])
      expect(output.map((value) => JSON.parse(value))).toEqual([item.result])
      expect(directories).toEqual(["/a/project"])
      if (item.args[0] === "mission" && item.args[1] === "create") {
        expect(bodies).toEqual([{ productPillar: "code", title: "Draft", request: "Inspect", requestID: "draft-once" }])
      }
      if (item.args[0] === "task" && item.args[1] === "create") {
        expect(bodies).toEqual([{ productPillar: "code", promptProfile: "base", request: "Inspect" }])
      }
      if (item.args[0] === "task" && item.args[1] === "message") {
        expect(bodies).toEqual([{ text: "Inspect", source: "cli", requestID: "inspect-once" }])
      }
      if (item.args[0] === "task" && item.args[1] === "cancel") {
        const lines: string[] = []
        const humanOutput = spyOn(UI, "println").mockImplementation((value) => {
          lines.push(String(value))
        })
        try {
          await cli().parseAsync([...item.args, "--url", server.url.origin, "--format", "table"])
          expect(lines).toEqual(["Task t1: cancelling"])
        } finally {
          humanOutput.mockRestore()
        }
      }
      if (item.args[0] === "question" && item.args[1] === "reply") {
        expect(bodies).toEqual([{ answers: [["Use alpha, then beta"], ["a,b", " c "]] }])
      }
    } finally {
      capture.mockRestore()
      await server.stop(true)
    }
  })
}

for (const action of ["list", "archive"]) {
  test(`Ledger ${action} forwards the complete server continuation`, async () => {
    const observed: URL[] = []
    const page = { rows: [], nextCursor: null }
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        observed.push(new URL(request.url))
        return Response.json(page)
      },
    })
    const capture = spyOn(console, "log").mockImplementation(() => {})
    try {
      await cli().parseAsync([
        "ledger",
        action,
        "--url",
        server.url.origin,
        "--format",
        "json",
        "--cursor-updated",
        "123",
        "--cursor-pinned",
        "false",
        "--cursor-row-key",
        "task:t1",
      ])
      expect(Object.fromEntries(observed[0]!.searchParams)).toMatchObject({
        cursorUpdated: "123",
        cursorPinned: "false",
        cursorRowKey: "task:t1",
      })
    } finally {
      capture.mockRestore()
      await server.stop(true)
    }
  })
}

test("Mission CLI creates and reads a draft through the real isolated server", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
      const output: string[] = []
      const capture = spyOn(console, "log").mockImplementation((value) => {
        output.push(String(value))
      })
      try {
        const common = ["--url", server.url.origin, "--dir", project.path, "--format", "json"]
        const create = [
          "mission",
          "create",
          "--pillar",
          "code",
          "--title",
          "CLI draft",
          "--request",
          "Inspect only",
          "--request-id",
          "cli-draft-retry",
          ...common,
        ]
        await cli().parseAsync(create)
        await cli().parseAsync(create)
        const created = JSON.parse(output[0]!)
        expect(typeof created.missionID).toBe("string")
        expect(created.productPillar).toBe("code")
        expect(JSON.parse(output[1]!).missionID).toBe(created.missionID)
        output.length = 0
        await cli().parseAsync(["mission", "list", ...common])
        expect(JSON.parse(output[0]!).map((entry: { missionID: string }) => entry.missionID)).toContain(
          created.missionID,
        )
      } finally {
        capture.mockRestore()
        await server.stop(true)
      }
    },
  })
}, 60_000)

test("Mission list forwards the explicit project and compound cursor", async () => {
  const queries: Record<string, string>[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      queries.push(Object.fromEntries(new URL(request.url).searchParams))
      return Response.json([])
    },
  })
  const capture = spyOn(console, "log").mockImplementation(() => {})
  try {
    await cli().parseAsync([
      "mission",
      "list",
      "--url",
      server.url.origin,
      "--format=json",
      "--dir",
      "/project scope",
      "--cursor-updated",
      "123",
      "--cursor-session-id",
      "ses_cursor",
      "--archived",
      "--limit",
      "7",
      "--search",
      "notes",
    ])
    expect(queries).toEqual([
      {
        directory: "/project scope",
        cursorUpdated: "123",
        cursorSessionID: "ses_cursor",
        archived: "true",
        limit: "7",
        search: "notes",
      },
    ])
  } finally {
    capture.mockRestore()
    await server.stop(true)
  }
})
