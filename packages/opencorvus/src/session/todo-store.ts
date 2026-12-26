import { Bus } from "@/bus"
import { redactInlinePayloads } from "@/util/inline-base64"
import z from "zod"
import { Database, asc, eq, inArray } from "../storage/db"
import type { Message } from "./message"
import { TodoSnapshotTable, TodoTable } from "./session.sql"
import { Todo } from "./todo"

export namespace TodoStore {
  export interface Snapshot {
    todos: Todo.Info[]
    updatedAt: number
  }

  /**
   * Extract the latest completed `todo` tool projection from a chronological
   * sequence of messages. Shared by session fork and fresh snapshot import so
   * both materialize identical persisted todo state.
   */
  export function extractHistoricalTodos(
    messages: readonly { parts: readonly Message.Part[] }[],
  ): { found: boolean; todos: Todo.Info[] } {
    for (let mi = messages.length - 1; mi >= 0; mi -= 1) {
      const parts = messages[mi]!.parts
      for (let pi = parts.length - 1; pi >= 0; pi -= 1) {
        const part = parts[pi]!
        if (part.type === "tool" && part.tool === "todo" && part.state.status === "completed") {
          const rawTodos = part.state.metadata?.todos
          if (!Array.isArray(rawTodos)) continue
          const parsedTodos = z.array(Todo.Info).safeParse(rawTodos)
          if (!parsedTodos.success) continue
          return {
            found: true,
            todos: parsedTodos.data.map((todo) => ({
              content: redactInlinePayloads(todo.content),
              status: todo.status,
              priority: todo.priority,
            })),
          }
        }
      }
    }
    return { found: false, todos: [] }
  }

  export function persistProjectionInTransaction(
    db: Database.TxOrDb,
    input: { sessionID: string; revision: number; todos: readonly Todo.Info[] },
  ): void {
    if (input.todos.length === 0) return
    db.insert(TodoSnapshotTable)
      .values({ session_id: input.sessionID, revision: input.revision })
      .onConflictDoUpdate({
        target: TodoSnapshotTable.session_id,
        set: { revision: input.revision },
      })
      .run()
    db.insert(TodoTable)
      .values(
        input.todos.map((todo, position) => ({
          session_id: input.sessionID,
          content: redactInlinePayloads(todo.content),
          status: todo.status,
          priority: todo.priority,
          position,
        })),
      )
      .run()
  }

  export async function update(input: { sessionID: string; todos: Todo.Info[] }): Promise<Todo.Info[]> {
    const validatedTodos = z.array(Todo.WriteInfo).parse(input.todos)
    const sanitizedTodos: Todo.Info[] = validatedTodos.map((todo) => ({
      content: redactInlinePayloads(todo.content),
      status: todo.status,
      priority: todo.priority,
    }))
    const updatedAt = Database.transaction((db) => {
      const current = db
        .select({ revision: TodoSnapshotTable.revision })
        .from(TodoSnapshotTable)
        .where(eq(TodoSnapshotTable.session_id, input.sessionID))
        .get()
      const revision = Math.max(Date.now(), (current?.revision ?? 0) + 1)
      db.insert(TodoSnapshotTable)
        .values({ session_id: input.sessionID, revision })
        .onConflictDoUpdate({
          target: TodoSnapshotTable.session_id,
          set: { revision },
        })
        .run()
      db.delete(TodoTable).where(eq(TodoTable.session_id, input.sessionID)).run()
      if (sanitizedTodos.length > 0) {
        db.insert(TodoTable)
          .values(
            sanitizedTodos.map((todo, position) => ({
              session_id: input.sessionID,
              content: todo.content,
              status: todo.status,
              priority: todo.priority,
              position,
            })),
          )
          .run()
      }
      return revision
    })
    await Bus.publishAfterCommit(Todo.Event.Updated, { sessionID: input.sessionID, todos: sanitizedTodos, updatedAt })
    return sanitizedTodos
  }

  export function get(sessionID: string) {
    const rows = Database.use((db) =>
      db.select().from(TodoTable).where(eq(TodoTable.session_id, sessionID)).orderBy(asc(TodoTable.position)).all(),
    )
    return rows.map((row) =>
      Todo.Info.parse({
        content: row.content,
        status: row.status,
        priority: row.priority,
      }),
    )
  }

  const TODO_QUERY_CHUNK_SIZE = 200

  export function getBySessionIDs(sessionIDsInput: string[]): Map<string, Snapshot> {
    const sessionIDs = [...new Set(sessionIDsInput.map((sessionID) => sessionID.trim()).filter(Boolean))]
    const snapshots = new Map<string, Snapshot>(sessionIDs.map((sessionID) => [sessionID, { todos: [], updatedAt: 0 }]))
    if (sessionIDs.length === 0) return snapshots
    const [rows, revisions] = Database.readSnapshot((db) => {
      const fetchedRows: (typeof TodoTable.$inferSelect)[] = []
      const fetchedRevisions: (typeof TodoSnapshotTable.$inferSelect)[] = []
      for (let index = 0; index < sessionIDs.length; index += TODO_QUERY_CHUNK_SIZE) {
        const chunk = sessionIDs.slice(index, index + TODO_QUERY_CHUNK_SIZE)
        fetchedRows.push(
          ...db
            .select()
            .from(TodoTable)
            .where(inArray(TodoTable.session_id, chunk))
            .orderBy(asc(TodoTable.session_id), asc(TodoTable.position))
            .all(),
        )
        fetchedRevisions.push(
          ...db.select().from(TodoSnapshotTable).where(inArray(TodoSnapshotTable.session_id, chunk)).all(),
        )
      }
      return [fetchedRows, fetchedRevisions] as const
    })
    for (const row of revisions) {
      const snapshot = snapshots.get(row.session_id)
      if (!snapshot) {
        throw new Error(`TodoStore.getBySessionIDs returned unrequested snapshot ${row.session_id}`)
      }
      snapshot.updatedAt = row.revision
    }
    for (const row of rows) {
      const snapshot = snapshots.get(row.session_id)
      if (!snapshot) {
        throw new Error(`TodoStore.getBySessionIDs returned unrequested session ${row.session_id}`)
      }
      snapshot.todos.push(
        Todo.Info.parse({
          content: row.content,
          status: row.status,
          priority: row.priority,
        }),
      )
    }
    return snapshots
  }
}
