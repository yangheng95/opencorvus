import { Filesystem } from "../util/filesystem"
import path from "path"
import { randomUUID } from "crypto"
import { Database } from "../storage/db"
import { ProjectTable, registeredProject } from "./project.sql"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { type Row, RegisteredDirectoryConflictError, DirectoryOccurrenceChangedError } from "./project-contracts"

export async function acquireRegistrationAdmissions(directories: readonly string[]) {
  const canonical = await Promise.all(
    directories.map(async (directory) => ({ directory, key: await ProjectDirectoryAdmission.key(directory) })),
  )
  const ordered = [...new Map(canonical.map((entry) => [entry.key, entry])).values()]
    .sort((left, right) => left.key.length - right.key.length || left.key.localeCompare(right.key))
    .filter(
      (entry, index, entries) =>
        !entries.slice(0, index).some((ancestor) => Filesystem.contains(ancestor.key, entry.key)),
    )
  const operationID = randomUUID()
  const tokens: ProjectDirectoryAdmission.Token[] = []
  try {
    for (const entry of ordered) {
      const registration = await ProjectDirectoryAdmission.acquire({
        directory: entry.directory,
        operationID,
        kind: "registration",
      })
      if (registration.outcome === "owned") {
        throw new Error("Project registration unexpectedly resolved as owned")
      }
      tokens.push(registration.token)
    }
    return tokens
  } catch (error) {
    if (tokens.length > 0) ProjectDirectoryAdmission.settleMany(tokens, () => undefined)
    throw error
  }
}

export function ownershipProjection(rows: readonly Row[]) {
  return rows
    .map(({ id, generation, worktree, sandboxes, time_updated }) => ({
      id,
      generation,
      worktree,
      sandboxes,
      time_updated,
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

export async function capturePhysicalRegistrationAuthority(projectID: string, directories: readonly string[], owners = [projectID]) {
  const rows = Database.runOutsideContext(() => Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all()))
  const candidates = await Promise.all(
    directories.map(async (directory) => ({ directory, key: await ProjectDirectoryAdmission.key(directory) })),
  )
  const resolveRegistered = (currentRows: readonly Row[]) =>
    Promise.all(
      currentRows.flatMap((row) =>
        [row.worktree, ...row.sandboxes].map(async (directory) => ({
          projectID: row.id,
          directory,
          key: await ProjectDirectoryAdmission.key(directory),
        })),
      ),
    )
  const registered = await resolveRegistered(rows)
  const conflictsWith = (
    currentCandidates: readonly { directory: string; key: string }[],
    currentRegistered: readonly { projectID: string; directory: string; key: string }[],
  ) =>
    [
      ...new Set(
        currentRegistered
          .filter(
            (entry) =>
              !owners.includes(entry.projectID) && currentCandidates.some((candidate) => candidate.key === entry.key),
          )
          .map((entry) => entry.projectID),
      ),
    ].sort()
  const assertNoPhysicalOwner = (
    currentCandidates: readonly { directory: string; key: string }[],
    currentRegistered: readonly { projectID: string; directory: string; key: string }[],
  ) => {
    const conflictingProjectIDs = conflictsWith(currentCandidates, currentRegistered)
    if (conflictingProjectIDs.length === 0) return
    throw new RegisteredDirectoryConflictError({
      directory: path.resolve(currentCandidates[0]?.directory ?? ""),
      projectIDs: [projectID, ...conflictingProjectIDs].sort(),
      message: `Cannot register a physical directory already owned by Project${conflictingProjectIDs.length === 1 ? "" : "s"} ${conflictingProjectIDs.join(", ")}`,
    })
  }
  assertNoPhysicalOwner(candidates, registered)
  return {
    async revalidate() {
      const currentCandidates = await Promise.all(
        candidates.map(async ({ directory }) => ({
          directory,
          key: await ProjectDirectoryAdmission.key(directory),
        })),
      )
      if (JSON.stringify(currentCandidates) !== JSON.stringify(candidates)) {
        throw new DirectoryOccurrenceChangedError({
          directory: path.resolve(directories[0] ?? ""),
          message: "Project physical directory ownership changed while registration waited for admission",
        })
      }
      // The candidate's durable admission is now held. Re-read the current
      // registry and resolve only the ownership relation that can affect this
      // candidate. Disjoint Project commits are irrelevant, while a peer
      // that won the queue through another alias is rejected before commit.
      const currentRows = Database.runOutsideContext(() => Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all()))
      assertNoPhysicalOwner(currentCandidates, await resolveRegistered(currentRows))
    },
  }
}
