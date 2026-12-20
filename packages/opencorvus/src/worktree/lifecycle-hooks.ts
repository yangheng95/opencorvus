import { Log } from "../util/log"

export const log = Log.create({ service: "worktree" })
export const caseInsensitiveCache = new Map<string, boolean>()

export const DIRECTORY_REMOVE_TIMEOUT_MS = 15_000
export const DIRECTORY_REMOVE_RETRY_DELAY_MS = 250
type AfterPhysicalDirectoryRemovalHook = (directory: string) => void | Promise<void>
type AfterResetHardHook = (input: { directory: string; targetCommit: string }) => void | Promise<void>
type AfterSandboxAliasObservationHook = (directory: string) => void | Promise<void>
type BeforeRemovalSettlementHook = (directory: string) => void | Promise<void>
type BeforeBranchRemovalHook = (input: { branch: string; targetCommit: string }) => void | Promise<void>
type AfterResetStartupHook = (input: { directory: string }) => void | Promise<void>
export let afterPhysicalDirectoryRemoval: AfterPhysicalDirectoryRemovalHook | undefined
export let afterResetHard: AfterResetHardHook | undefined
export let afterSandboxAliasObservation: AfterSandboxAliasObservationHook | undefined
export let beforeRemovalSettlement: BeforeRemovalSettlementHook | undefined
export let beforeBranchRemoval: BeforeBranchRemovalHook | undefined
export let afterResetStartup: AfterResetStartupHook | undefined

export namespace TestHooks {
  export function installAfterResetStartup(hook: AfterResetStartupHook) {
    const previous = afterResetStartup
    afterResetStartup = hook
    return {
      [Symbol.dispose]() {
        if (afterResetStartup === hook) afterResetStartup = previous
      },
    }
  }
  export function installAfterPhysicalDirectoryRemoval(hook: AfterPhysicalDirectoryRemovalHook) {
    const previous = afterPhysicalDirectoryRemoval
    afterPhysicalDirectoryRemoval = hook
    return {
      [Symbol.dispose]() {
        if (afterPhysicalDirectoryRemoval === hook) afterPhysicalDirectoryRemoval = previous
      },
    }
  }

  export function installAfterResetHard(hook: AfterResetHardHook) {
    const previous = afterResetHard
    afterResetHard = hook
    return {
      [Symbol.dispose]() {
        if (afterResetHard === hook) afterResetHard = previous
      },
    }
  }

  export function installAfterSandboxAliasObservation(hook: AfterSandboxAliasObservationHook) {
    const previous = afterSandboxAliasObservation
    afterSandboxAliasObservation = hook
    return {
      [Symbol.dispose]() {
        if (afterSandboxAliasObservation === hook) afterSandboxAliasObservation = previous
      },
    }
  }

  export function installBeforeRemovalSettlement(hook: BeforeRemovalSettlementHook) {
    const previous = beforeRemovalSettlement
    beforeRemovalSettlement = hook
    return {
      [Symbol.dispose]() {
        if (beforeRemovalSettlement === hook) beforeRemovalSettlement = previous
      },
    }
  }

  export function installBeforeBranchRemoval(hook: BeforeBranchRemovalHook) {
    const previous = beforeBranchRemoval
    beforeBranchRemoval = hook
    return {
      [Symbol.dispose]() {
        if (beforeBranchRemoval === hook) beforeBranchRemoval = previous
      },
    }
  }
}
