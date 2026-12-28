import { Database as SQLite } from "bun:sqlite"
import { expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import type { PluginHookContext } from "@opencorvus-ai/plugin"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Config } from "@/config/config"
import { Plugin } from "@/plugin"
import { reconcilePlugins, state } from "@/plugin/host/state-and-services"
import { Instance } from "@/project/instance"
import { ExtensionHost, type ExtensionHostInstance } from "@/runtime/extension-host"
import { SCHEMA_DDL } from "@/storage/ddl"
import { reconcileDerivedIndexesInTransaction } from "@/storage/derived-index"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { readSchemaObjectShape } from "@/storage/schema-contract"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { memoryDirectory } from "./fixture/memory"

async function plugin(directory: string, name: string, body: string) {
  const file = path.join(directory, name + ".ts")
  await writeFile(file, `export default async () => ({ ${body} })`)
  return pathToFileURL(file).href
}

function select(directory: string, ...plugin: string[]) {
  return Instance.provide({ directory, async fn() {
    const loaded = await state()
    await reconcilePlugins({ ...await Config.get(), plugin })
    return loaded
  } })
}

const waitingHook = `
  "shell.env": async ({ entered, release, finished }, output, context) => {
    output.env.status = "in progress"
    entered.resolve(context)
    await release.promise
    output.env.status = "completed"
    finished.resolve()
  }
`

function startHook(host: ExtensionHostInstance, abortSignal?: AbortSignal) {
  const entered = Promise.withResolvers<PluginHookContext>()
  const release = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const output = { env: { status: "original" } }
  const result = host.triggerHook("shell.env", { cwd: ".", entered, release, finished, abortSignal }, output)
    .catch((error: unknown) => error)
  return { result, output, entered: entered.promise, release: release.resolve, finished: finished.promise }
}

test("F-255 hung callbacks time out independently and late writes stay in their private output", async () => {
  await using project = await memoryDirectory()
  const { host } = await select(project.path, await plugin(project.path, "waiting", waitingHook))
  const hung = startHook(host)
  const late = startHook(host)
  const context = await late.entered
  expect(context.deadline).toBeGreaterThan(Date.now())
  expect(late.output.env.status).toBe("original")
  for (const call of [hung, late]) {
    const error = await call.result
    expect(error).toBeInstanceOf(Plugin.PluginHookError)
    expect(error).toMatchObject({ code: "PLUGIN_HOOK_TIMEOUT" })
    expect((await call.entered).signal.reason).toBe(error)
  }
  late.release()
  await late.finished
  expect(late.output).toEqual({ env: { status: "original" } })
  await Instance.disposeAll()
  expect(host.disposed).toBe(true)
}, 30_000)

test("F-255 replacement cancels the previous generation and preserves another project's live callback", async () => {
  await using first = await memoryDirectory()
  await using second = await memoryDirectory()
  const waiting = await plugin(first.path, "waiting", waitingHook)
  const next = await plugin(first.path, "next", '"shell.env": async (_, out) => { out.env.status = "new" }')
  const a = await select(first.path, waiting)
  const b = await select(second.path, waiting)
  const previous = a.current
  const old = startHook(a.host)
  const other = startHook(b.host)
  const [oldContext, otherContext] = await Promise.all([old.entered, other.entered])
  await select(first.path, next)
  expect(await old.result).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
  expect(oldContext.signal.aborted).toBe(true)
  expect(previous.host.disposed).toBe(true)
  await expect(previous.lifetime.run("retired", () => "value")).rejects.toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
  expect(await a.host.triggerHook("shell.env", { cwd: "." }, { env: {} })).toEqual({ env: { status: "new" } })
  other.release()
  expect(await other.result).toEqual({ env: { status: "completed" } })
  expect(otherContext.signal.aborted).toBe(true)
  expect(old.output.env.status).toBe("original")
})

test("F-255 caller cancellation and Instance disposal settle unresolved plugin calls", async () => {
  await using project = await memoryDirectory()
  const loaded = await select(project.path, await plugin(project.path, "waiting", waitingHook))
  const controller = new AbortController()
  const first = startHook(loaded.host, controller.signal)
  const context = await first.entered
  const reason = new Error("caller stopped")
  controller.abort(reason)
  expect(await first.result).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED", cause: reason })
  expect(context.signal.aborted).toBe(true)
  const second = startHook(loaded.host)
  const active = await second.entered
  await Instance.disposeAll()
  expect(await second.result).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
  expect(active.signal.aborted).toBe(true)
  expect(loaded.current.host.disposed).toBe(true)
  await expect(loaded.host.triggerHook("shell.env", {}, {})).rejects.toMatchObject({ code: "EXTENSION_HOST_DISPOSED" })
})

test("F-255 disposal shares a single drain with reentrant cancellation listeners", async () => {
  const host = ExtensionHost.create()
  const entered = Promise.withResolvers<void>()
  let reentered: Promise<void> | undefined
  await host.register({
    id: "reentrant",
    kind: "js-plugin",
    register(ctx) {
      ctx.registerHook("*", async (_, _input, _output, context) => {
        context!.signal.addEventListener("abort", () => { reentered = host.dispose() })
        entered.resolve()
        await new Promise<void>(() => {})
      })
    },
  })
  const result = host.triggerHook("shell.env", {}, {}).catch((error: unknown) => error)
  await entered.promise
  const retiring = host.dispose()
  expect(reentered).toBe(retiring)
  await retiring
  expect(await result).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
})

test("F-255 ordered hooks commit together, preserve schema behavior, and propagate failures", async () => {
  await using project = await memoryDirectory()
  const first = await plugin(project.path, "first", `
    "tool.definition": async (_, output, { signal }) => {
      output.description += "first"
      signal.addEventListener("abort", () => {
        output.description = "expired"
        delete output.parameters.shape.count
      })
    }
  `)
  const second = await plugin(project.path, "second", `
    "tool.definition": async ({ toolID }, output) => {
      output.description += ":second"
      if (toolID === "fail") throw new Error("definition rejected")
    }
  `)
  const loaded = await select(project.path, first, second)
  const output = { description: "", parameters: z.object({ count: z.number() }) }
  await expect(loaded.host.triggerHook("tool.definition", { toolID: "fail" }, output))
    .rejects.toThrow("definition rejected")
  expect(output.description).toBe("")
  expect(output.parameters.parse({ count: 3 })).toEqual({ count: 3 })
  expect(await loaded.host.triggerHook("tool.definition", { toolID: "ok" }, output)).toBe(output)
  expect(output.description).toBe("first:second")
  expect(output.parameters.parse({ count: 7 })).toEqual({ count: 7 })
})

test("F-255 failed config or service initialization keeps the committed generation available for retry", async () => {
  await using project = await memoryDirectory()
  const original = await plugin(project.path, "original", '"shell.env": async (_, out) => { out.env.value = "active" }')
  const failed = await plugin(project.path, "failed", 'config: async () => { throw new Error("config rejected") }')
  const invalid = await plugin(project.path, "invalid", 'service: async () => { throw new Error("service rejected") }')
  const stalled = await plugin(project.path, "stalled", `
    config: async draft => {
      draft.username = "partial"
      await new Promise(() => {})
    }
  `)
  const loaded = await select(project.path, original)
  await Instance.provide({ directory: project.path, async fn() {
    const candidate = { ...await Config.get(), username: "original", plugin: [stalled] }
    await expect(reconcilePlugins(candidate)).rejects.toMatchObject({ code: "PLUGIN_HOOK_TIMEOUT" })
    expect(candidate.username).toBe("original")
  } })
  await expect(select(project.path, failed)).rejects.toThrow("config rejected")
  await expect(select(project.path, invalid)).rejects.toMatchObject({ name: "PluginServiceRegistrationError" })
  expect(await loaded.host.triggerHook("shell.env", {}, { env: {} })).toEqual({ env: { value: "active" } })
  const valid = await plugin(project.path, "valid", '"shell.env": async (_, out) => { out.env.value = "retried" }')
  await select(project.path, valid)
  expect(await loaded.host.triggerHook("shell.env", {}, { env: {} })).toEqual({ env: { value: "retried" } })
}, 30_000)

const event = BusEvent.define("test.wave12b.hook", z.object({ text: z.string() }))

test("F-255 one replacement revokes event delivery and in-flight service work together", async () => {
  await using project = await memoryDirectory()
  const file = path.join(project.path, "events.ts")
  await writeFile(file, `export default async ({ initialization }) => {
    const entered = Promise.withResolvers()
    let configured
    return {
      config: async (_, context) => { configured = context.signal },
      event: async ({ event, signal }, context) => {
        if (event.type !== "test.wave12b.hook") return
        entered.resolve({ signal, context })
        await new Promise(() => {})
      },
      service: async ({ signal: registered }) => ({
        id: "events",
        app: {
          async fetch() {
            const { signal, context } = await entered.promise
            return Response.json({
              initialized: initialization.signal.aborted,
              configured: configured.aborted,
              registered: registered.aborted,
              event: signal === context.signal && context.deadline > 0,
              status: signal.aborted ? "cancelled" : "running",
            })
          },
        },
      }),
    }
  }`)
  await select(project.path, pathToFileURL(file).href)
  await Instance.provide({ directory: project.path, async fn() {
    await Plugin.init()
    const service = (await Plugin.services()).get("events")!
    const status = async () => (await service.app.fetch(new Request("http://localhost/status"))).json()
    const delivery = Bus.publish(event, { text: "enter" }).catch((error: unknown) => error)
    expect(await status()).toEqual({
      initialized: true, configured: true, registered: true, event: true, status: "running",
    })
    const entered = Promise.withResolvers<PluginHookContext>()
    const serving = Plugin.withServices(async (_, context) => {
      entered.resolve(context)
      await new Promise<void>(() => {})
    }).catch((error: unknown) => error)
    const context = await entered.promise
    await reconcilePlugins({ ...await Config.get(), plugin: [] })
    expect(await delivery).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
    expect(await serving).toMatchObject({ code: "PLUGIN_HOOK_CANCELLED" })
    expect(context.signal.aborted).toBe(true)
    expect(await status()).toMatchObject({ status: "cancelled" })
  } })
})

function plan(db: SQLite, sql: string) {
  return queryAllFinalized<{ detail: string }>(db, "EXPLAIN QUERY PLAN " + sql).map(row => row.detail)
}

test("F-25 project and session deletion use indexed searches for all nine child references", () => {
  using db = new SQLite(":memory:")
  db.exec("PRAGMA foreign_keys = ON")
  db.exec(SCHEMA_DDL)
  const lookups = {
    project: [
      ["workspace", "project_id"],
      ["global_user_memory_note", "source_project_id"],
      ["rsi_audit_log", "project_id"],
      ["rsi_genome_generation", "project_id"],
      ["rsi_capsule_v16", "project_id"],
      ["rsi_skill_v16", "project_id"],
    ],
    session: [
      ["engine_task", "session_id"],
      ["global_user_memory_note", "source_session_id"],
      ["rsi_capsule_v16", "source_session_id"],
    ],
  }
  for (const [owner, references] of Object.entries(lookups)) {
    const steps = plan(db, `DELETE FROM ${owner} WHERE id = 'owner'`)
    expect(new Set(steps.map(step => step.split(" ")[0]))).toEqual(new Set(["SEARCH"]))
    for (const [table, column] of references) {
      const index = table + "_" + column.replace(/_id$/, "_idx")
      expect(steps).toContain(`SEARCH ${table} USING COVERING INDEX ${index} (${column}=?)`)
    }
  }
})

const sparseLookups = [
  ["protocol_event_task_idx", "task_id = 'tsk_wave12' ORDER BY seq"],
  ["protocol_event_session_idx", "session_id = 'ses_wave12' ORDER BY seq"],
  ["protocol_event_interaction_idx", "interaction_id = 'int_wave12' ORDER BY seq"],
  ["protocol_event_stream_idx", "stream_id = 'stream' ORDER BY seq"],
  ["protocol_event_task_type_session_status_idx",
    "task_id = 'tsk_wave12' AND type = 'agent.execution.lifecycle' AND session_id = 'ses_wave12' ORDER BY emitted_at DESC, seq DESC"],
  ["protocol_event_session_type_status_order_idx",
    "session_id = 'ses_wave12' AND type = 'agent.execution.lifecycle' ORDER BY emitted_at DESC, seq DESC"],
] as const

test("F-78 v38 to v39 preserves rows and matches fresh schema, including ordered recovery lookups", () => {
  using db = new SQLite(":memory:")
  const anchor = DATABASE_MIGRATIONS.find(step => step.version === 37)!
  const previous = DATABASE_MIGRATIONS.find(step => step.version === 38)!
  db.exec(anchor.ddl!)
  db.exec(previous.sql!)
  db.exec(`
    PRAGMA application_id = ${DATABASE_APPLICATION_ID};
    PRAGMA user_version = 38;
    PRAGMA foreign_keys = ON;
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES('prj_wave12','/project',1,1,'[]','11111111-1111-4111-8111-111111111111');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES('ses_wave12','prj_wave12','session','/project','Preserved','1','assistant',1,1);
    INSERT INTO global_user_memory_note(id,content,source_project_id,source_session_id,time_created,time_updated)
      VALUES('note','Preserved note','prj_wave12','ses_wave12',1,2);
    INSERT INTO engine_task(id,project_id,session_id,source,product_pillar,title,request,system_artifacts,priority,time_created)
      VALUES('tsk_wave12','prj_wave12','ses_wave12','test','code','Preserved task','request','[]','normal',1);
    INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,task_id,session_id,interaction_id,stream_id,
                               source,seq,emitted_at,payload) VALUES
      ('owner','event','agent.execution.lifecycle','task','tsk_wave12','prj_wave12',NULL,NULL,NULL,NULL,'task',1,1,'{}'),
      ('early','event','agent.execution.lifecycle','interaction','int_wave12','prj_wave12','tsk_wave12','ses_wave12','int_wave12','stream','session',1,2,'{}'),
      ('late','event','agent.execution.lifecycle','interaction','int_wave12','prj_wave12','tsk_wave12','ses_wave12','int_wave12','stream','session',2,3,'{}');
  `)
  const history = () => ["project", "session", "engine_task", "global_user_memory_note", "protocol_event"]
    .map(table => queryAllFinalized(db, `SELECT rowid, * FROM ${table} ORDER BY rowid`))
  const before = history()
  expect(before.map(rows => rows.length)).toEqual([1, 1, 1, 1, 3])
  const open = (sqlite: SQLite) => migrateSchema({
    sqlite, databasePath: ":memory:", applicationId: DATABASE_APPLICATION_ID, migrations: DATABASE_MIGRATIONS,
    currentDDL: SCHEMA_DDL, reconcileDerivedIndexes: reconcileDerivedIndexesInTransaction, validate() {},
  })
  expect(open(db)).toMatchObject({ action: "migrated", from: 38, to: 39 })
  expect(schemaVersion(db)).toBe(39)
  expect(history()).toEqual(before)
  using fresh = new SQLite(":memory:")
  expect(open(fresh)).toMatchObject({ action: "initialized", to: 39 })
  expect(readSchemaObjectShape(db)).toEqual(readSchemaObjectShape(fresh))

  using reopened = SQLite.deserialize(db.serialize())
  expect(open(reopened)).toMatchObject({ action: "validated", from: 39, to: 39 })
  const partial = queryAllFinalized<{ name: string }>(reopened,
    "SELECT name FROM pragma_index_list('protocol_event') WHERE partial = 1").map(row => row.name)
  for (const [index, lookup] of sparseLookups) {
    const query = "SELECT * FROM protocol_event WHERE " + lookup
    expect(partial).toContain(index)
    expect(plan(reopened, query)).toEqual([expect.stringContaining("SEARCH protocol_event USING INDEX " + index + " ")])
    expect(queryAllFinalized<{ id: string }>(reopened, query).map(row => row.id))
      .toEqual(lookup.includes("DESC") ? ["late", "early"] : ["early", "late"])
  }
  const owner = "SELECT id FROM protocol_event WHERE aggregate_type = 'task' AND aggregate_id = 'tsk_wave12' AND task_id IS NULL ORDER BY seq"
  expect(plan(reopened, owner)).toEqual([expect.stringContaining("USING INDEX protocol_event_aggregate_seq_idx")])
  expect(queryAllFinalized(reopened, owner)).toEqual([{ id: "owner" }])
  expect(queryAllFinalized(reopened, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }])
})
