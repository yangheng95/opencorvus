import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { LspManager } from "../src/lsp/manager"
import { loadMcpListView } from "../src/cli/cmd/mcp"
import { Server } from "../src/server/server"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { createTask } from "./fixture/conversation-artifact"

afterEach(async () => {
  await LspManager.disposeAll()
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Slices U-V backend, LSP, CLI, and HTTP query contracts (U-02 through U-06)", () => {
  test("U-02: cold workspace_symbols opens the representative file first and preserves already-open document versions", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-lsp-u02-"))
    const appFile = path.join(tempDir, "app.ts")
    const lspScript = path.join(tempDir, "fake-lsp.mjs")
    await writeFile(appFile, "export function U_double(x: number) { return x * 2 }\n", "utf8")
    // Stdio LSP stub that mimics typescript-language-server's lazy project loading:
    // workspace/symbol fails with error code 1 ("No Project.") until textDocument/didOpen is received,
    // and echoes the opened document version and text in the symbol containerName for proof.
    await writeFile(
      lspScript,
      `
const opened = new Map();
let buf = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n");
  process.stdout.write(body);
}
function handle(msg) {
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { workspaceSymbolProvider: true, hoverProvider: true } } });
  }
  if (msg.method === "textDocument/didOpen") {
    const doc = msg.params.textDocument;
    opened.set(doc.uri, { version: doc.version, text: doc.text, openCount: (opened.get(doc.uri)?.openCount ?? 0) + 1 });
    return;
  }
  if (msg.method === "textDocument/didChange") {
    const uri = msg.params.textDocument.uri;
    const prev = opened.get(uri) ?? { openCount: 0 };
    opened.set(uri, { version: msg.params.textDocument.version, text: msg.params.contentChanges[0].text, openCount: prev.openCount });
    return;
  }
  if (msg.method === "textDocument/hover") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { contents: { kind: "markdown", value: "hover-ok" } } });
  }
  if (msg.method === "workspace/symbol") {
    if (opened.size === 0) {
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: 1, message: "No Project." } });
    }
    const entries = [...opened.entries()].map(([uri, state]) => ({
      name: msg.params.query || "U_double",
      kind: 12,
      containerName: "v" + state.version + ":" + state.text.trim(),
      location: { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } } },
    }));
    return send({ jsonrpc: "2.0", id: msg.id, result: entries });
  }
  if (msg.method === "shutdown") {
    return send({ jsonrpc: "2.0", id: msg.id, result: null });
  }
  if (msg.method === "exit") {
    process.exit(0);
  }
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx === -1) break;
    const header = buf.slice(0, idx).toString("ascii");
    const m = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (!m) break;
    const len = Number(m[1]);
    if (buf.length < idx + 4 + len) break;
    const body = buf.slice(idx + 4, idx + 4 + len).toString("utf8");
    buf = buf.slice(idx + 4 + len);
    handle(JSON.parse(body));
  }
});
`,
      "utf8",
    )

    const lspConfig = {
      enabled: true,
      servers: {
        typescript: {
          command: [process.execPath, lspScript],
          extensions: [".ts"],
        },
      },
    }

    try {
      // 1. Cold workspace_symbols with relative representative filePath opens app.ts and succeeds on first call
      const cold = await LspManager.queryCodeIntelligence({
        workspaceRoot: tempDir,
        action: "workspace_symbols",
        filePath: "app.ts",
        query: "U_double",
        config: lspConfig,
      })
      expect(cold.serverID).toBe("typescript")
      expect(cold.result).toEqual([
        expect.objectContaining({
          name: "U_double",
          containerName: "v1:export function U_double(x: number) { return x * 2 }",
        }),
      ])

      // 2. Subsequent active-client workspace_symbols without filePath succeeds
      const active = await LspManager.queryCodeIntelligence({
        workspaceRoot: tempDir,
        action: "workspace_symbols",
        query: "U_double",
        config: lspConfig,
      })
      expect(active.serverID).toBe("typescript")
      expect(active.result).toHaveLength(1)

      // 3. Synchronize an unsaved in-memory buffer version 2 via editor hover, then re-run workspace_symbols
      // with filePath and confirm version 2 and unsaved buffer text are preserved (not overwritten from disk)
      await LspManager.hoverForEditor({
        workspaceRoot: tempDir,
        path: "app.ts",
        content: "export function U_unsaved() { return 99 }\n",
        line: 1,
        character: 1,
        config: lspConfig,
      })
      const afterUnsaved = await LspManager.queryCodeIntelligence({
        workspaceRoot: tempDir,
        action: "workspace_symbols",
        filePath: "app.ts",
        query: "U_unsaved",
        config: lspConfig,
      })
      expect(afterUnsaved.result).toEqual([
        expect.objectContaining({
          name: "U_unsaved",
          containerName: "v2:export function U_unsaved() { return 99 }",
        }),
      ])
    } finally {
      await LspManager.disposeAll()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  test("U-03: GET /task/:taskID/conversation/session/:sessionID rejects combining after_event_sequence with live resumption cursors", async () => {
    await using project = await memoryProject("u03-session-cursors")
    const task = await createTask(project.path, "U03 Cursor Exclusivity")
    const sessionID = task.scope.sessionID

    const combined = await runOutsideInstanceContext(() =>
      Server.App().request(
        `/task/${encodeURIComponent(task.taskID)}/conversation/session/${encodeURIComponent(sessionID)}?after_event_sequence=0&after_live_sequence=0&after_live_epoch=1`,
        { headers: { "x-opencorvus-directory": project.path } },
      ),
    )
    expect(combined.status).toBe(400)
    const combinedBody = await combined.text()
    expect(combinedBody).toContain("after_event_sequence")

    const eventsOnly = await runOutsideInstanceContext(() =>
      Server.App().request(
        `/task/${encodeURIComponent(task.taskID)}/conversation/session/${encodeURIComponent(sessionID)}?after_event_sequence=0`,
        { headers: { "x-opencorvus-directory": project.path } },
      ),
    )
    expect(eventsOnly.status).toBe(200)
    const eventsJson = (await eventsOnly.json()) as { transcriptMode: string }
    expect(eventsJson.transcriptMode).toBe("snapshot")

    const liveOnly = await runOutsideInstanceContext(() =>
      Server.App().request(
        `/task/${encodeURIComponent(task.taskID)}/conversation/session/${encodeURIComponent(sessionID)}?after_live_sequence=0&after_live_epoch=1`,
        { headers: { "x-opencorvus-directory": project.path } },
      ),
    )
    expect(liveOnly.status).toBe(200)
  })

  test("U-04: loadMcpListView reports unobserved local config offline and live server statuses when attached", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-mcp-u04-"))
    await mkdir(path.join(tempDir, ".opencorvus"), { recursive: true })
    await writeFile(
      path.join(tempDir, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({
        mcp: {
          audit_u: { type: "local", command: ["echo", "hi"], enabled: true },
          off_u: { type: "local", command: ["echo", "off"], enabled: false },
        },
      }),
      "utf8",
    )

    const liveServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/config") {
          return Response.json({
            mcp: {
              audit_u: { type: "local", command: ["echo", "hi"], enabled: true },
              off_u: { type: "local", command: ["echo", "off"], enabled: false },
            },
          })
        }
        if (url.pathname === "/mcp") {
          return Response.json({
            audit_u: { status: "connected" },
            off_u: { status: "disabled", reason: "manual_disconnect" },
          })
        }
        return new Response("Not Found", { status: 404 })
      },
    })

    try {
      const localView = await loadMcpListView({ dir: tempDir, envUrl: "" })
      expect(localView.scope).toBe("local_config")
      expect(localView.entries).toEqual([
        expect.objectContaining({
          name: "audit_u",
          statusText: expect.stringMatching(/unobserved|未查询实时状态/),
        }),
        expect.objectContaining({
          name: "off_u",
          statusText: expect.stringMatching(/disabled by config|配置已禁用/),
        }),
      ])

      const attachedView = await loadMcpListView({ url: liveServer.url.origin, dir: tempDir })
      expect(attachedView.scope).toBe("server")
      expect(attachedView.serverUrl).toBe(liveServer.url.origin + "/")
      expect(attachedView.entries).toEqual([
        expect.objectContaining({
          name: "audit_u",
          statusIcon: "✓",
          statusText: expect.stringMatching(/connected|已连接/i),
        }),
        expect.objectContaining({
          name: "off_u",
          statusIcon: "○",
          statusText: expect.stringMatching(/disconnected manually|已手动断开/i),
        }),
      ])
    } finally {
      liveServer.stop(true)
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  test("U-05 + horizontal routes: search, VCS, squad, and rollout endpoints enforce strict decimal integer query limits", async () => {
    await using project = await memoryProject("u05-decimal-limits")
    await writeFile(path.join(project.path, "badge.txt"), "U_double badge\n", "utf8")

    const rejected = [
      "/find?pattern=U_double&limit=0x1",
      "/find?pattern=U_double&limit=1e0",
      "/find?pattern=U_double&limit=",
      "/find/file?query=badge&limit=0x1",
      "/find/file?query=badge&limit=1e0",
      "/find/file?query=badge&limit=",
      "/vcs/log?limit=0x1",
      "/vcs/log?limit=1e0",
      "/vcs/diff?context=0x2",
      "/vcs/diff?context=1e0",
      "/vcs/diff?context=",
      "/expert-squad/diagnostics?limit=0x1",
      "/expert-squad/market?limit=1e0",
      "/experimental/project-memory?unresolvedOffset=0x1",
      "/experimental/project-memory/rollouts?limit=0x1",
      "/experimental/project-memory/rollouts/ses_missing?offset=0x1&limit=200",
    ]
    for (const url of rejected) {
      const res = await runOutsideInstanceContext(() =>
        Server.App().request(url, { headers: { "x-opencorvus-directory": project.path } }),
      )
      expect(res.status, `Expected 400 for ${url}`).toBe(400)
    }

    const acceptedFind = await runOutsideInstanceContext(() =>
      Server.App().request("/find?pattern=U_double&limit=1", {
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(acceptedFind.status).toBe(200)

    const acceptedFile = await runOutsideInstanceContext(() =>
      Server.App().request("/find/file?query=badge&limit=1", {
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(acceptedFile.status).toBe(200)

    const acceptedMarket = await runOutsideInstanceContext(() =>
      Server.App().request("/expert-squad/market?limit=5", {
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(acceptedMarket.status).toBe(200)
  })

  test("U-06: GET /space/artifacts rejects incomplete cursorName and stray cursorName outside sort=name", async () => {
    const invalidQueries = [
      "/space/artifacts?sort=name&cursorName=audit",
      "/space/artifacts?cursorName=audit",
      "/space/artifacts?sort=updated&cursorPinned=false&cursorTime=1000&cursorName=audit&cursorID=ia:s:a",
      "/space/artifacts?cursorPinned=false&cursorTime=1000&cursorName=audit&cursorID=ia:s:a",
      "/space/artifacts?sort=name&cursorPinned=false&cursorTime=1000&cursorID=ia:s:a",
    ]
    for (const query of invalidQueries) {
      const res = await runOutsideInstanceContext(() => Server.App().request(query))
      expect(res.status, `Expected 400 for ${query}`).toBe(400)
    }

    const validNameCursor = await runOutsideInstanceContext(() =>
      Server.App().request("/space/artifacts?sort=name&cursorPinned=false&cursorTime=1000&cursorName=audit&cursorID=ia:s:a"),
    )
    expect(validNameCursor.status).toBe(200)

    const validUpdatedCursor = await runOutsideInstanceContext(() =>
      Server.App().request("/space/artifacts?sort=updated&cursorPinned=false&cursorTime=1000&cursorID=ia:s:a"),
    )
    expect(validUpdatedCursor.status).toBe(200)
  })
})
