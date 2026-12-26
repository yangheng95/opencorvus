import { afterAll, describe, expect, spyOn, test } from "bun:test"
import {
  acquireControlLease,
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  ControlLeaseFenceLostError,
  currentControlLeaseInTransaction,
  releaseControlLease,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
  renewControlLeaseInTransaction,
} from "../src/engine/control-lease"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Database, eq } from "../src/storage/db"
import { EngineControlActivationLeaseGrantTable as Grant } from "../src/engine/engine.sql"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

describe("control lease settlement", () => {
  test.each(["assert", "renew", "acquire", "release"])("an explicit handback remains final across clock rollback during %s", async operation => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const target = { target: "session_control" as const, targetID: Identifier.ascending("session_control") }
      const now = Date.now()
      using clock = spyOn(Date, "now").mockReturnValue(now - 50_000)
      const previous = acquireControlLease({
        ...target, ownerOccurrenceID: "original", now: now - 50_000, leaseMilliseconds: 180_000,
      }).lease
      const identity = { ...target, leaseID: previous.id, ownerOccurrenceID: previous.owner_occurrence_id }
      const releasedAt = now + 60_000
      clock.mockReturnValue(releasedAt)
      expect(releaseControlLease({ ...identity, now: releasedAt })).toBe(true)
      clock.mockReturnValue(now)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      if (operation === "assert") {
        expect(() => Database.use(db => assertControlLeaseInTransaction(db, { ...identity, now })))
          .toThrow(ControlLeaseFenceLostError)
      }
      if (operation === "renew") {
        expect(() => renewControlLease({ ...identity, leaseMilliseconds: 120_000 })).toThrow(ControlLeaseFenceLostError)
      }
      if (operation === "release") {
        releaseControlLease({ ...identity, now })
        expect(Database.use(db => currentControlLeaseInTransaction(db, target.target, target.targetID)))
          .toEqual({ ...previous, expires_at: releasedAt })
      }
      const successor = acquireControlLease({ ...target, ownerOccurrenceID: "next", now, leaseMilliseconds: 180_000 })
      expect(successor).toMatchObject({ acquired: true, lease: { owner_occurrence_id: "next" } })
      expect(Database.use(db => db.select().from(Grant).where(eq(Grant.lease_id, previous.id)).all())).toEqual([{
        lease_id: previous.id, ordinal: 1, time_created: previous.time_activated, expires_at: previous.expires_at,
      }])
    } })
  })

  test("a heartbeat after clock rollback preserves the granted deadline across restart", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const now = Date.now()
      const input = {
        target: "session_control" as const, targetID: Identifier.ascending("session_control"),
        ownerOccurrenceID: "maintainer", leaseMilliseconds: 120_000,
      }
      using clock = spyOn(Date, "now").mockReturnValue(now)
      const { lease } = acquireControlLease({ ...input, now })
      const heartbeat = { ...input, leaseID: lease.id }
      const deadline = now + 180_000
      let renewed: number
      {
        clock.mockReturnValue(now + 60_000)
        expect(renewControlLease(heartbeat)).toBe(deadline)
        clock.mockReturnValue(now + 20_000)
        renewed = renewControlLease(heartbeat)
      }
      Database.close()
      clock.mockReturnValue(now + 150_000)
      const contender = acquireControlLease({ ...input, ownerOccurrenceID: "contender", now: now + 150_000 })
      const grants = Database.use(db => db.select().from(Grant).where(eq(Grant.lease_id, lease.id)).orderBy(Grant.ordinal).all())
      expect({ renewed, contender, grants }).toEqual({
        renewed: deadline,
        contender: { acquired: false, lease: { ...lease, expires_at: deadline } },
        grants: [
          { lease_id: lease.id, ordinal: 1, time_created: now, expires_at: now + 120_000 },
          { lease_id: lease.id, ordinal: 2, time_created: now + 60_000, expires_at: deadline },
          { lease_id: lease.id, ordinal: 3, time_created: now + 20_000, expires_at: deadline },
        ],
      })
    } })
  })

  test("a heartbeat delayed past expiry leaves the original grant intact for a successor", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const target = { target: "session_control" as const, targetID: Identifier.ascending("session_control") }
      const previous = Database.immediateTransaction(db => acquireControlLeaseInTransaction(db, {
        ...target, ownerOccurrenceID: "earlier-session", now: Date.now() - 60_000, leaseMilliseconds: 10_000,
      })).lease
      const delayed = {
        ...target, leaseID: previous.id, ownerOccurrenceID: previous.owner_occurrence_id,
        now: previous.time_activated + 1, expiresAt: previous.time_activated + 120_001, leaseMilliseconds: 120_000,
      }
      let rejected: unknown
      try {
        renewControlLease(delayed)
      } catch (error) {
        rejected = error
      }
      expect(Database.use(db => currentControlLeaseInTransaction(db, target.target, target.targetID))).toEqual(previous)
      expect(rejected).toBeInstanceOf(ControlLeaseFenceLostError)
      const next = acquireControlLease({
        ...target, ownerOccurrenceID: "later-session", now: Date.now(), leaseMilliseconds: 120_000,
      })
      expect(next).toMatchObject({ acquired: true, lease: { owner_occurrence_id: "later-session" } })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(() => renewControlLease(delayed)).toThrow(ControlLeaseFenceLostError)
      expect(Database.use(db => db.select().from(Grant).where(eq(Grant.lease_id, previous.id)).all())).toEqual([{
        lease_id: previous.id, ordinal: 1, time_created: previous.time_activated, expires_at: previous.expires_at,
      }])
      expect(Database.use(db => currentControlLeaseInTransaction(db, target.target, target.targetID))).toEqual(next.lease)
    } })
  })

  test("one transaction carries an exact domain activation through acquire, renewal, assertion and settlement", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const targetID = Identifier.ascending("call")
        const activationID = Identifier.ascending("activity")
        const now = Date.now()
        const lifecycle = Database.immediateTransaction((db) => {
          const acquired = acquireControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID,
            ownerOccurrenceID: "domain-activation-owner",
            now,
            leaseMilliseconds: 10_000,
            leaseID: activationID,
          })
          if (!acquired.acquired) throw new Error("Expected the domain activation to acquire its lease")
          const deadline = renewControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID,
            leaseID: activationID,
            ownerOccurrenceID: "domain-activation-owner",
            leaseMilliseconds: 20_000,
          })
          const grant = db.select().from(Grant).where(eq(Grant.lease_id, activationID)).all().find(row => row.ordinal === 2)!
          expect(grant.expires_at).toBe(grant.time_created + 20_000)
          expect(deadline).toBe(grant.expires_at)
          const asserted = assertControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID,
            leaseID: activationID,
            ownerOccurrenceID: "domain-activation-owner",
            now: now + 200,
          })
          const released = releaseControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID,
            leaseID: activationID,
            ownerOccurrenceID: "domain-activation-owner",
            now: now + 300,
          })
          return { acquired: acquired.lease, asserted, released, deadline }
        })

        expect(lifecycle).toMatchObject({
          acquired: { id: activationID, owner_occurrence_id: "domain-activation-owner" },
          asserted: { id: activationID, expires_at: lifecycle.deadline },
          released: true,
        })
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "task_root_ingress", targetID))).toMatchObject(
          {
            id: activationID,
            expires_at: now + 300,
          },
        )
      },
    })
  })

  test("a release fenced to the exact lease ends it and frees the target for the next owner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const targetID = Identifier.ascending("call")
        const now = 3_000_000
        using clock = spyOn(Date, "now").mockReturnValue(now)
        const held = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-one",
          now,
          leaseMilliseconds: 120_000,
        })
        expect(held.acquired).toBe(true)

        clock.mockReturnValue(now + 25)
        expect(
          releaseControlLease({
            target: "effect",
            targetID,
            leaseID: held.lease.id,
            ownerOccurrenceID: "owner-one",
            now: now + 25,
          }),
        ).toBe(true)
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "effect", targetID))).toMatchObject({
          id: held.lease.id,
          expires_at: now + 25,
        })

        const next = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-two",
          now: now + 25,
          leaseMilliseconds: 120_000,
        })
        expect(next.acquired).toBe(true)
        expect(next.lease.owner_occurrence_id).toBe("owner-two")
      },
    })
  })

  test("a same-time contender observes the durable winner and can retry its exact identity later", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const targetID = Identifier.ascending("call")
      const now = 3_500_000
      using clock = spyOn(Date, "now").mockReturnValue(now)
      const base = { target: "effect" as const, targetID, now, leaseMilliseconds: 1_000 }
      const first = acquireControlLease({ ...base, ownerOccurrenceID: "original", leaseID: "lease_Z" })
      expect(releaseControlLease({ target: "effect", targetID, leaseID: first.lease.id,
        ownerOccurrenceID: "original", now })).toBe(true)
      const next = { ...base, ownerOccurrenceID: "next", leaseID: "lease_A" }
      expect(() => acquireControlLease(next)).toThrow(ControlLeaseFenceLostError)
      expect(Database.use(db => currentControlLeaseInTransaction(db, base.target, targetID))).toMatchObject({
        id: first.lease.id, owner_occurrence_id: "original", expires_at: now,
      })
      clock.mockReturnValue(now + 1)
      const admitted = acquireControlLease({ ...next, now: now + 1 })
      expect(admitted).toMatchObject({ acquired: true, lease: { id: "lease_A", time_activated: now + 1 } })
      expect(acquireControlLease({ ...base, ownerOccurrenceID: "rival", now: now + 2 }))
        .toEqual({ acquired: false, lease: admitted.lease })
      expect(Database.use(db => assertControlLeaseInTransaction(db, {
        target: "effect", targetID, leaseID: next.leaseID, ownerOccurrenceID: "next", now: now + 2,
      }))).toEqual(admitted.lease)
    } })
  })

  test("explicit replacement advances the same durable order across a clock regression and restart", async () => {
    await using project = await memoryProject()
    const targetID = Identifier.ascending("call")
    const now = 3_600_000
    const base = { target: "task_root_ingress" as const, targetID, now, leaseMilliseconds: 10_000 }
    const winner = await Instance.provide({ directory: project.path, fn: async () => {
      using clock = spyOn(Date, "now").mockReturnValue(now)
      const first = acquireControlLease({ ...base, leaseID: "act_Z", ownerOccurrenceID: "first" })
      const next = { ...base, leaseID: "act_a", ownerOccurrenceID: "second", supersedeLeaseID: first.lease.id }
      clock.mockReturnValue(now - 1)
      expect(() => acquireControlLease({ ...next, now: now - 1 })).toThrow(ControlLeaseFenceLostError)
      clock.mockReturnValue(now)
      const acquired = acquireControlLease(next)
      expect(acquired).toMatchObject({ acquired: true, lease: { id: "act_a", owner_occurrence_id: "second" } })
      return acquired.lease
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      expect(Database.use(db => currentControlLeaseInTransaction(db, base.target, targetID))).toEqual(winner)
      using clock = spyOn(Date, "now").mockReturnValue(now)
      expect(() => acquireControlLease({ ...base, leaseID: "act_B", ownerOccurrenceID: "delayed", supersedeLeaseID: winner.id }))
        .toThrow(ControlLeaseFenceLostError)
    } })
  })

  test("the successor owns the current physical lease after a superseded holder's handback", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const targetID = Identifier.ascending("call")
        const now = 4_000_000
        using clock = spyOn(Date, "now").mockReturnValue(now)
        const first = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-same",
          now,
          leaseMilliseconds: 1_000,
        })
        expect(first.acquired).toBe(true)
        clock.mockReturnValue(now + 1_000)
        const second = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-same",
          now: now + 1_000,
          leaseMilliseconds: 120_000,
          leaseID: "replacement-physical-lease",
        })
        expect(second.acquired).toBe(true)
        expect(second.lease.id).toBe("replacement-physical-lease")

        // Owner identity alone is not an identity: the first attempt's stale
        // handback must not end the live second attempt.
        expect(
          releaseControlLease({
            target: "effect",
            targetID,
            leaseID: first.lease.id,
            ownerOccurrenceID: "owner-same",
            now: now + 1_100,
          }),
        ).toBe(false)
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "effect", targetID))).toMatchObject({
          id: "replacement-physical-lease",
          owner_occurrence_id: "owner-same",
          expires_at: now + 1_000 + 120_000,
        })
      },
    })
  })

  test("the error-path release reports a lease it no longer owns rather than raising", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const targetID = Identifier.ascending("call")
        const now = 6_000_000
        using clock = spyOn(Date, "now").mockReturnValue(now)
        const mine = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-losing",
          now,
          leaseMilliseconds: 1_000,
        })
        expect(mine.acquired).toBe(true)
        clock.mockReturnValue(now + 1_000)
        const taken = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-taking",
          now: now + 1_000,
          leaseMilliseconds: 120_000,
        })
        expect(taken.acquired).toBe(true)

        // A caller on an error path is already carrying the failure that
        // matters. Discovering that the lease has moved on must be reported,
        // never raised in place of that failure.
        expect(
          releaseControlLeaseOnErrorPath({
            target: "effect",
            targetID,
            leaseID: mine.lease.id,
            ownerOccurrenceID: "owner-losing",
            now: now + 1_100,
          }),
        ).toEqual({ released: false })
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "effect", targetID))).toMatchObject({
          id: taken.lease.id,
        })
      },
    })
  })

  test("the error-path release reports a successful handback", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const targetID = Identifier.ascending("call")
        const now = 5_000_000
        using clock = spyOn(Date, "now").mockReturnValue(now)
        const held = acquireControlLease({
          target: "effect",
          targetID,
          ownerOccurrenceID: "owner-error-path",
          now,
          leaseMilliseconds: 120_000,
        })
        expect(held.acquired).toBe(true)
        clock.mockReturnValue(now + 5)
        expect(
          releaseControlLeaseOnErrorPath({
            target: "effect",
            targetID,
            leaseID: held.lease.id,
            ownerOccurrenceID: "owner-error-path",
            now: now + 5,
          }),
        ).toEqual({ released: true })
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "effect", targetID))).toMatchObject({
          expires_at: now + 5,
        })
      },
    })
  })
})
