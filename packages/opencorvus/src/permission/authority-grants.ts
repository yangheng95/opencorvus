import { Instance } from "@/project/instance"
import { Database, NotFoundError, and, desc, eq, sql } from "@/storage/db"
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
  const rows = await history(projectID)
  const inactive = new Set(
    rows
      .filter((row) => row.event_type === "revoked" || row.event_type === "expired")
      .map((row) => row.source_event_id)
      .filter((value): value is string => Boolean(value)),
  )
  return rows.filter((row) => row.event_type === "grant_created" && !inactive.has(row.id))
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
