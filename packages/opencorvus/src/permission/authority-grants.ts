import { Instance } from "@/project/instance"
import { Database, NotFoundError, and, desc, eq, getTableColumns, inArray, notExists, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { PermissionLedgerTable } from "./permission.sql"
import { permissionRequestOwnerBelongsToProject } from "./project-authority"
import { activeGrantRequest, appendEvent, type LedgerRow } from "./authority-ledger"

export async function history(projectID = Instance.project.id) {
  const rows = Database.use((db) =>
    db
      .select()
      .from(PermissionLedgerTable)
      .where(permissionRequestOwnerBelongsToProject(projectID))
      .orderBy(desc(sql`rowid`))
      .all(),
  )
  // Resolve sparse deltas from this one project-scoped read. A migration
  // index is a locator for a grant use, never the decision itself.
  const events = new Map(rows.map(row => [row.id, row]))
  const requests = new Map<string, LedgerRow>()
  const decisions = new Map<string, LedgerRow>()
  for (const row of rows) {
    if (row.event_type === "requested") requests.set(row.request_id, row)
    if (row.decision_slot !== row.request_id) continue
    const authority = row.event_type === "grant_decision_indexed" ? events.get(row.source_event_id!) : row
    if (authority?.request_id === row.request_id) decisions.set(row.request_id, authority)
  }
  return rows.map(row => {
    const request = requests.get(row.request_id)!
    const decision = decisions.get(row.request_id)
    const retired = row.event_type === "stale" && row.decision_slot === null &&
      decision !== undefined && row.source_event_id === decision.id
    return {
      ...row,
      facts: {
        kind: retired ? "retirement" as const : row.event_type,
        projectID: request.project_id,
        sessionID: request.session_id,
        taskID: request.task_id,
        messageID: request.message_id,
        toolCallID: request.tool_call_id,
        toolName: request.tool_name,
        summary: request.summary,
        mode: request.mode,
        effectClass: request.effect_class,
        decision: decision && {
          id: decision.id, type: decision.event_type, scope: decision.decision_scope,
          actorID: decision.actor_id, reason: decision.reason,
        },
      },
    }
  })
}

export async function grants(projectID = Instance.project.id): Promise<LedgerRow[]> {
  const owner = alias(PermissionLedgerTable, "grant_owner")
  const terminal = alias(PermissionLedgerTable, "grant_terminal")
  const grant = PermissionLedgerTable
  return Database.use((db) =>
    db.select({
      ...getTableColumns(grant),
      project_id: owner.project_id,
      session_id: owner.session_id,
      task_id: owner.task_id,
      message_id: owner.message_id,
      tool_call_id: owner.tool_call_id,
      mode: owner.mode,
      policy_revision: owner.policy_revision,
      provider_kind: owner.provider_kind,
      provider_id: owner.provider_id,
      provider_digest: owner.provider_digest,
      tool_name: owner.tool_name,
      effect_class: owner.effect_class,
      scope_version: owner.scope_version,
      scope: owner.scope,
      fingerprint: owner.fingerprint,
      summary: owner.summary,
    })
      .from(owner)
      .innerJoin(grant, and(eq(grant.request_id, owner.request_id), eq(grant.event_type, "grant_created")))
      .where(and(
        eq(owner.project_id, projectID),
        eq(owner.event_type, "requested"),
        notExists(db.select({ id: terminal.id }).from(terminal).where(and(
          eq(terminal.request_id, grant.request_id),
          eq(terminal.source_event_id, grant.id),
          inArray(terminal.event_type, ["revoked", "expired"]),
        ))),
      ))
      .orderBy(desc(sql`${grant}.rowid`))
      .all(),
  )
}

function terminateGrant(grantID: string, actorID: string, action: { type: "revoked" } | { type: "expired"; reason: string }) {
  Database.immediateTransaction(db => {
    const grant = db.select().from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.id, grantID),
      eq(PermissionLedgerTable.event_type, "grant_created"),
      permissionRequestOwnerBelongsToProject(Instance.project.id),
    )).get()
    if (!grant) throw new NotFoundError({ message: `Permission grant not found: ${grantID}` })
    const request = activeGrantRequest(db, grant)
    if (!request) return
    appendEvent(request, action.type, {
      source_event_id: grant.id,
      actor_id: actorID,
      ...(action.type === "expired" ? { reason: action.reason } : {}),
    })
  })
}

export async function revoke(grantID: string, actorID = "local-operator"): Promise<void> {
  terminateGrant(grantID, actorID, { type: "revoked" })
}

export async function expire(grantID: string, reason: string, actorID = "system"): Promise<void> {
  terminateGrant(grantID, actorID, { type: "expired", reason })
}
