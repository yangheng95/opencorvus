import { Instance } from "@/project/instance"
import { Database, NotFoundError, and, desc, eq, getTableColumns, inArray, notExists, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { PermissionLedgerTable } from "./permission.sql"
import { permissionRequestOwnerBelongsToProject } from "./project-authority"
import { activeGrantRequest, appendEvent, type LedgerRow } from "./authority-ledger"

export async function history(projectID = Instance.project.id): Promise<LedgerRow[]> {
  return Database.use((db) =>
    db
      .select()
      .from(PermissionLedgerTable)
      .where(permissionRequestOwnerBelongsToProject(projectID))
      .orderBy(desc(sql`rowid`))
      .all(),
  )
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
