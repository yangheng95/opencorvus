import {
  type WelcomeSuggestionLaunchMode,
  WelcomeSuggestionsResponseSchema,
  normalizeWelcomeLocale,
  refreshLocks,
  SUGGESTION_LEASE_TTL_MS,
  SUGGESTION_RETRY_DELAY_MS,
  WELCOME_SUGGESTIONS_SYSTEM_PROMPT,
  log,
} from "./contracts-and-starters"
import { resolveSuggestionScope, welcomePolicy } from "./scope"
import { collectWelcomeEvidence } from "./evidence"
import { starterResponse, parseStoredSuggestions, parseCandidateSuggestions } from "./results"
import { Database, and, eq, gt, sql, asc } from "@/storage/db"
import { WelcomeSuggestionCacheTable } from "../memory.sql"
import { withKeyedLock } from "@/util/lock"
import { randomUUID } from "node:crypto"
import { sliceUtf16 } from "@/util/utf8"
import { sanitizeMemoryText } from "../sanitize-text"
import { Config } from "@/config/config"
import { memoryPolicy } from "../policy"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Instance } from "@/project/instance"
import { memoryDirectory } from "../global-source"
import { ProjectTable } from "@/project/project.sql"
import z from "zod"

export const ResponseSchema = WelcomeSuggestionsResponseSchema.extend({
  refreshState: z.enum(["idle", "refreshing", "backoff", "leased"]),
  nextRetryAt: z.number().int().positive().optional(),
  leaseExpiresAt: z.number().int().positive().optional(),
})
type WelcomeSuggestionsResponse = z.infer<typeof ResponseSchema>

// Lease IDs are opaque to other processes. Only the owner can report active
// synthesis, including when a different process already holds the same key.
const leaseOwner = randomUUID() + ":"
function refreshState(cached?: typeof WelcomeSuggestionCacheTable.$inferSelect) {
  const now = Date.now()
  if (cached?.lease_expires_at && cached.lease_expires_at > now) {
    return {
      refreshState: cached.lease_id?.startsWith(leaseOwner) ? "refreshing" as const : "leased" as const,
      leaseExpiresAt: cached.lease_expires_at,
    }
  }
  if (cached?.retry_after && cached.retry_after > now) {
    return { refreshState: "backoff" as const, nextRetryAt: cached.retry_after }
  }
  return { refreshState: "idle" as const }
}

export async function get(input?: {
  directory?: string | null
  locale?: string | null
  launchMode?: WelcomeSuggestionLaunchMode
}): Promise<WelcomeSuggestionsResponse> {
  const locale = normalizeWelcomeLocale(input?.locale)
  const resolved = resolveSuggestionScope(input?.directory)
  const policy = await welcomePolicy(resolved)
  const evidence = collectWelcomeEvidence(resolved, locale, policy)

  if (!evidence.hasPersonalizationSignal) return { ...starterResponse(evidence, input?.launchMode), refreshState: "idle" }
  const cached = Database.use((db) =>
    db
      .select()
      .from(WelcomeSuggestionCacheTable)
      .where(
        and(
          eq(WelcomeSuggestionCacheTable.scope_key, resolved.scopeKey),
          eq(WelcomeSuggestionCacheTable.locale, locale),
        ),
      )
      .get(),
  )

  const storedItems = cached ? parseStoredSuggestions(cached.suggestions) : []
  if (cached && storedItems.length >= 3 && ((resolved.scope === "project" && policy.globalEnabled) || cached.source_digest === evidence.sourceDigest)) {
    const stale = cached.source_digest !== evidence.sourceDigest
    return {
      scope: resolved.scope,
      locale,
      source: "personalized",
      stale,
      hasPersonalizationSignal: evidence.hasPersonalizationSignal,
      updatedAt: cached.time_updated,
      ...refreshState(cached),
      items: storedItems,
    }
  }

  return { ...starterResponse(evidence, input?.launchMode), ...refreshState(cached) }
}

export async function refresh(input?: {
  directory?: string | null
  locale?: string | null
  launchMode?: WelcomeSuggestionLaunchMode
  force?: boolean
  abort?: AbortSignal
}): Promise<WelcomeSuggestionsResponse> {
  const locale = normalizeWelcomeLocale(input?.locale)
  const resolved = resolveSuggestionScope(input?.directory)
  const lockKey = `${resolved.scopeKey}\0${locale}`

  return withKeyedLock(
    refreshLocks,
    lockKey,
    async () => {
      input?.abort?.throwIfAborted()
      const policy = await welcomePolicy(resolved)
      const evidence = collectWelcomeEvidence(resolved, locale, policy)
      if (!evidence.hasPersonalizationSignal) return { ...starterResponse(evidence, input?.launchMode), refreshState: "idle" as const }

      const now = Date.now()
      const leaseID = leaseOwner + randomUUID()
      const table = WelcomeSuggestionCacheTable

      const claim = Database.immediateTransaction((db) => {
        const existing = db
          .select()
          .from(table)
          .where(and(eq(table.scope_key, resolved.scopeKey), eq(table.locale, locale)))
          .get()

        const existingItems = existing ? parseStoredSuggestions(existing.suggestions) : []
        if (
          !input?.force &&
          existing &&
          existingItems.length >= 3 &&
          existing.source_digest === evidence.sourceDigest
        ) {
          return { settled: true as const }
        }
        if (existing?.lease_expires_at && existing.lease_expires_at > now) {
          return { settled: true as const }
        }
        if (!input?.force && existing?.retry_after && existing.retry_after > now) {
          return { settled: true as const }
        }

        db.insert(table)
          .values({
            scope_key: resolved.scopeKey,
            locale,
            project_id: resolved.projectID,
            suggestions: existingItems,
            source_digest: existing?.source_digest ?? "",
            lease_id: leaseID,
            lease_expires_at: now + SUGGESTION_LEASE_TTL_MS,
            time_created: now,
            time_updated: existing?.time_updated ?? now,
          })
          .onConflictDoUpdate({
            target: [table.scope_key, table.locale],
            set: {
              lease_id: leaseID,
              lease_expires_at: now + SUGGESTION_LEASE_TTL_MS,
            },
          })
          .run()
        return { settled: false as const }
      })

      if (claim.settled) {
        return get({ directory: input?.directory, locale, launchMode: input?.launchMode })
      }

      const owned = and(eq(table.scope_key, resolved.scopeKey), eq(table.locale, locale), eq(table.lease_id, leaseID))
      const releaseWithFailure = (errorMsg?: string) => {
        Database.immediateTransaction((db) => {
          const settledNow = Date.now()
          db.update(table)
            .set({
              lease_id: null,
              lease_expires_at: null,
              ...(errorMsg
                ? {
                    last_error: sliceUtf16(sanitizeMemoryText(errorMsg), 0, 500),
                    retry_after: settledNow + SUGGESTION_RETRY_DELAY_MS,
                  }
                : {}),
            })
            .where(owned)
            .run()
        })
      }

      const runGeneration = async () => {
        const [{ EffectiveConfig, memoryOrganizer }, { NonReplayableLLMActivityPolicy }] = await Promise.all([
          import("../organizer-runtime"),
          import("@/llm/activity"),
        ])
        const projectConfig = () => EffectiveConfig.effective(
          evidence.ownerSessionID ? { sessionID: evidence.ownerSessionID } : undefined,
        )
        const permitsEvidence = (config: Config.Info) => {
          const current = memoryPolicy(config.experimental?.memory)
          return current.enabled && (!policy.globalEnabled || current.globalEnabled)
        }
        let organizer: Awaited<ReturnType<typeof memoryOrganizer>>
        try {
          organizer = resolved.scope === "global"
            ? await memoryOrganizer(undefined, "global", { sessionID: evidence.ownerSessionID })
            : await memoryOrganizer(await projectConfig(), "project", { sessionID: evidence.ownerSessionID })
          if (!permitsEvidence(organizer.config)) {
            releaseWithFailure()
            return
          }
        } catch (error) {
          if (error instanceof MissingModelConfigError) {
            releaseWithFailure()
            return
          }
          throw error
        }

        input?.abort?.throwIfAborted()
        const rawText = await organizer.stream({
          sessionID: "welcome-suggestions",
          requestID: `welcome-suggestions:${resolved.scopeKey}:${locale}:${evidence.sourceDigest.slice(0, 12)}`,
          prompt: WELCOME_SUGGESTIONS_SYSTEM_PROMPT,
          messages: [{ role: "user", content: evidence.renderedEvidence }],
          policy: { ...NonReplayableLLMActivityPolicy, totalMs: 25_000 },
          abort: input?.abort,
          ...(resolved.scope === "project" && resolved.projectID ? { projectID: resolved.projectID } : {}),
          usagePurpose: resolved.scope === "global" ? "global-memory" : "project_memory",
          omitSessionAttribution: true,
        })
        input?.abort?.throwIfAborted()

        const generated = parseCandidateSuggestions(rawText)
        const currentScope = resolveSuggestionScope(input?.directory)
        if (currentScope.scopeKey !== resolved.scopeKey || !permitsEvidence(resolved.scope === "global" ? await Config.getGlobal() : await projectConfig())) {
          Database.immediateTransaction((db) => db.delete(table).where(owned).run())
          return
        }
        const currentPolicy = await welcomePolicy(currentScope)
        input?.abort?.throwIfAborted()
        const committed = Database.immediateTransaction((db) => {
          const current = collectWelcomeEvidence(currentScope, locale, currentPolicy)
          if (!current.hasPersonalizationSignal || current.sourceDigest !== evidence.sourceDigest) {
            db.delete(table).where(owned).run()
            return false
          }
          const settledNow = Date.now()
          return db
            .update(table)
            .set({
              suggestions: generated,
              source_digest: evidence.sourceDigest,
              lease_id: null,
              lease_expires_at: null,
              retry_after: null,
              last_error: null,
              time_updated: settledNow,
            })
            .where(and(owned, gt(table.lease_expires_at, settledNow)))
            .returning({ scope: table.scope_key })
            .get()
        })
        if (!committed) return
        log.info("welcome page quick-start suggestions refreshed", {
          scopeKey: resolved.scopeKey,
          locale,
          count: generated.length,
        })
      }

      try {
        const active = Instance.current()
        if (!active || (resolved.projectID && active.project.id !== resolved.projectID)) {
          const execDir = resolved.directory ?? memoryDirectory(evidence.ownerSessionID)
          if (!execDir) {
            releaseWithFailure()
            return get({ directory: input?.directory, locale, launchMode: input?.launchMode })
          }
          await Instance.provide({
            directory: execDir,
            fn: runGeneration,
          })
        } else {
          await runGeneration()
        }
      } catch (error) {
        if (input?.abort?.aborted) {
          releaseWithFailure()
          throw error
        }
        const msg = error instanceof Error ? error.message : String(error)
        releaseWithFailure(msg)
        log.warn("welcome suggestions refresh failed", {
          scopeKey: resolved.scopeKey,
          locale,
          error: msg,
        })
      }

      return get({ directory: input?.directory, locale, launchMode: input?.launchMode })
    },
    3 * 60_000,
    input?.abort,
  )
}

/**
 * Warm any already-active locale caches for `projectID` (and `global`) after
 * cross-session memory extraction/consolidation or preference updates.
 */
export async function warmExistingCachesForProject(input: {
  projectID: string
  directory?: string
  abort?: AbortSignal
}): Promise<void> {
  const projectScopeKey = `project:${input.projectID}`
  const cachedTargets = Database.use((db) =>
    db
      .select({
        scopeKey: WelcomeSuggestionCacheTable.scope_key,
        locale: WelcomeSuggestionCacheTable.locale,
      })
      .from(WelcomeSuggestionCacheTable)
      .where(sql`${WelcomeSuggestionCacheTable.scope_key} IN (${projectScopeKey}, 'global')`)
      .orderBy(asc(WelcomeSuggestionCacheTable.scope_key), asc(WelcomeSuggestionCacheTable.locale))
      .all(),
  )
  if (cachedTargets.length === 0) return

  const projectDir =
    input.directory ??
    Database.use(
      (db) =>
        db
          .select({ worktree: ProjectTable.worktree })
          .from(ProjectTable)
          .where(eq(ProjectTable.id, input.projectID))
          .get()?.worktree,
    )

  const project = resolveSuggestionScope(projectDir)
  if (project.projectID !== input.projectID) return
  const policy = await welcomePolicy(project)
  for (const target of cachedTargets) {
    if (input.abort?.aborted) return
    if (target.scopeKey === "global" && (!policy.enabled || !policy.globalEnabled)) continue
    const dir = target.scopeKey === "global" ? undefined : projectDir
    await refresh({
      directory: dir,
      locale: target.locale,
      abort: input.abort,
    }).catch(() => undefined)
  }
}
