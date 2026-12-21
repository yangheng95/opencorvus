import path from "path"
import z from "zod"
import { Global } from "../global"
import { Filesystem } from "../util/filesystem"
import { withSharedJsonFactLock } from "../util/process-lock"
import { Entry, OAuthCallbackTerminal, type RuntimeDefinition } from "./auth-schema"

export class LeaseRevokedError extends Error {
  override readonly name = "LeaseRevokedError"
  constructor(authKey: string) {
    super("MCP auth lease was revoked: " + authKey)
  }
}

export function filepath() {
  return path.join(Global.Path.data, "mcp-auth.json")
}
const Store = z.record(z.string(), Entry)
const storeLocks = new Map<string, Promise<unknown>>()
const CALLBACK_TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000
export const EXACT_MUTATION_ATTEMPTS = 3
export type Revision = string

/** The revision an absent or never-revoked entry reads as. */
export const INITIAL_REVISION: Revision = ""

/**
 * The durable revocation generation for one credential.
 *
 * A key with no entry reads as the initial generation. Generations are
 * random, so a generation captured before a removal can never match one
 * minted after a later revoke.
 */
export async function revision(authKey: string): Promise<Revision> {
  const data = await all()
  return data[authKey]?.revision ?? INITIAL_REVISION
}

/**
 * Ensure every OAuth provider admission captures a real durable revision.
 *
 * First binding preserves an existing lease. A genuinely different definition
 * retires the previous lease and active flow before admitting the new one.
 */
export async function ensureRevision(
  authKey: string,
  admit?: () => Promise<RuntimeDefinition | void>,
): Promise<Revision> {
  const candidate = crypto.randomUUID()
  let result: Revision | undefined
  let written: { revision: Revision; runtimeDefinition?: RuntimeDefinition } | undefined
  try {
    await mutate(async () => {
      const definition = (await admit?.()) ?? undefined
      const data = await all()
      const current = data[authKey]
      if (current?.revision && (!definition || sameFact(current.runtimeDefinition, definition))) {
        result = current.revision
        return
      }
      const entry = structuredClone(current ?? {})
      // An unbound record predates definition ownership. Preserve the
      // credential and active lease when admitting its canonical definition.
      const changed = definition && current?.runtimeDefinition && !sameFact(current.runtimeDefinition, definition)
      if (changed) terminalizeActiveFlow(entry, Date.now(), "revoked")
      result = changed || !current?.revision ? candidate : current.revision
      written = { revision: result, runtimeDefinition: definition ?? current?.runtimeDefinition }
      data[authKey] = Entry.parse({ ...entry, ...written })
      await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
    })
  } catch (error) {
    if (written) {
      const current = await get(authKey)
      if (current?.revision === written.revision && sameFact(current.runtimeDefinition, written.runtimeDefinition)) {
        return written.revision
      }
    }
    throw error
  }
  if (!result) throw new Error(`MCP auth revision admission did not settle: ${authKey}`)
  return result
}

function assertRevisionInStore(data: Record<string, Entry>, authKey: string, expected?: Revision) {
  if (expected === undefined) return
  // The empty generation is the absence of a lease, never a lease. A caller
  // presenting it skipped `beginCredentialLease`, and admitting it is what
  // let a value captured before a removal write into a recreated credential.
  if (expected === INITIAL_REVISION) {
    throw new Error(`MCP auth write presented an unestablished lease: ${authKey}`)
  }
  if ((data[authKey]?.revision ?? INITIAL_REVISION) !== expected) {
    throw new LeaseRevokedError(authKey)
  }
}

const SCOPED_KEY_VERSION = ":2:"

export function projectScopePrefix(projectID: string): string {
  const id = projectID.trim()
  if (!id || id.includes(":")) throw new Error("MCP auth scoped key requires a valid projectID")
  return `${SCOPED_KEY_VERSION}${id}:`
}

export function scopedKey(input: { projectID: string; mcpName: string }): string {
  return projectScopePrefix(input.projectID) + input.mcpName
}

export function parseScopedKey(authKey: string): { projectID: string; mcpName: string } | undefined {
  if (!authKey.startsWith(SCOPED_KEY_VERSION)) return undefined
  const separator = authKey.indexOf(":", SCOPED_KEY_VERSION.length)
  if (separator <= SCOPED_KEY_VERSION.length) return undefined
  return { projectID: authKey.slice(SCOPED_KEY_VERSION.length, separator), mcpName: authKey.slice(separator + 1) }
}

function isMissingAuthFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "ENOENT" || (error as { code?: unknown }).code === "ENOTDIR")
  )
}

export async function get(authKey: string): Promise<Entry | undefined> {
  const data = await all()
  return data[authKey]
}

/** Read the durable generation and matching credential material together. */
export async function readForUrl(
  authKey: string,
  serverUrl: string,
  credentialIdentity?: string,
): Promise<{ revision: Revision; credentials: Entry | undefined }> {
  const entry = await get(authKey)
  const revision = entry?.revision ?? INITIAL_REVISION
  if (
    !entry?.serverUrl ||
    entry.serverUrl !== serverUrl ||
    (credentialIdentity && entry.credentialIdentity !== credentialIdentity)
  ) {
    return { revision, credentials: undefined }
  }
  return { revision, credentials: entry }
}

export async function all(): Promise<Record<string, Entry>> {
  try {
    return Store.parse(await Filesystem.readJson<unknown>(filepath()))
  } catch (error) {
    if (isMissingAuthFileError(error)) return {}
    throw error
  }
}

/**
 * Read, change and replace the MCP credential store under one cross-process
 * lock, for the same reason `Auth` does: a second backend on the same data
 * root would otherwise overwrite a credential it never read. The revision
 * compare-and-swap runs inside this lock against the counter stored in the
 * file, so a revoke performed by another backend is visible to it.
 */
export function mutate<T>(run: () => Promise<T>): Promise<T> {
  return withSharedJsonFactLock({ locks: storeLocks, filepath: filepath(), empty: "{}", mode: 0o600, run })
}

export function sameFact(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export async function waitForExactMutationRetry(attempt: number): Promise<void> {
  if (attempt <= 0) return
  await new Promise<void>((resolve) => setTimeout(resolve, attempt * 10))
}

export async function updateStore(
  authKey: string,
  update: (entry: Entry | undefined) => Entry | undefined,
  expectedRevision?: Revision,
  finishingAccess?: { oauthState: string; ownerID: string } | "expired" | "observe",
  assertAdmission?: () => Promise<void>,
) {
  await mutate(async () => {
    await assertAdmission?.()
    // The comparison, the change and the replacement are one read-modify-write
    // inside the cross-process lock. Comparing against a value read before
    // the lock is what let a revoke performed between the two be missed.
    const data = await all()
    assertRevisionInStore(data, authKey, expectedRevision)
    const current = data[authKey]
    if (current?.oauthFinishing && finishingAccess !== "observe") {
      const exactOwner =
        typeof finishingAccess === "object" &&
        finishingAccess.oauthState === current.oauthFinishing.oauthState &&
        finishingAccess.ownerID === current.oauthFinishing.ownerID &&
        current.oauthFinishing.leaseExpiresAt > Date.now()
      const expiredOwner = finishingAccess === "expired" && current.oauthFinishing.leaseExpiresAt <= Date.now()
      if (!exactOwner && !expiredOwner) {
        throw new Error(`MCP OAuth finishing occurrence is not current: ${authKey}`)
      }
    }
    const next = update(current ? structuredClone(current) : undefined)
    // A lease keeps its revision and definition through its own writes.
    // Admission and retirement own changes to those facts.
    if (next) {
      data[authKey] = Entry.parse({
        ...next,
        revision: current?.revision,
        runtimeDefinition: current?.runtimeDefinition,
      })
    } else {
      delete data[authKey]
    }
    await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
  })
}

export function retainCallbackTerminals(entry: Entry, now: number): Record<string, OAuthCallbackTerminal> {
  return Object.fromEntries(
    Object.entries(entry.oauthCallbackTerminals ?? {}).filter(
      ([, terminal]) => terminal.completedAt + CALLBACK_TERMINAL_RETENTION_MS > now,
    ),
  )
}

export function publishTerminalInEntry(
  entry: Entry,
  oauthState: string,
  outcome: OAuthCallbackTerminal["outcome"],
  now: number,
): void {
  const terminals = retainCallbackTerminals(entry, now)
  const current = terminals[oauthState]
  if (current && current.outcome !== outcome) {
    throw new Error(`MCP OAuth callback occurrence already settled as ${current.outcome}: ${oauthState}`)
  }
  terminals[oauthState] = current ?? {
    outcome,
    completedAt: now,
    ...(entry.callbackGeneration ? { callbackGeneration: entry.callbackGeneration } : {}),
  }
  entry.oauthCallbackTerminals = terminals
}

export function terminalizeActiveFlow(entry: Entry, now: number, pendingOutcome: "revoked" | "superseded"): void {
  if (entry.oauthFinishing) {
    publishTerminalInEntry(entry, entry.oauthFinishing.oauthState, "exchange_uncertain", now)
  } else if (entry.oauthState) {
    publishTerminalInEntry(entry, entry.oauthState, pendingOutcome, now)
  }
  delete entry.oauthState
  delete entry.oauthFinishing
  delete entry.codeVerifier
  delete entry.callbackGeneration
  delete entry.callbackRedirectUrl
}
