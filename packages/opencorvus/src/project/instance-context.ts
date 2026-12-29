import type * as Project from "./project-contracts"
import { Context } from "../util/context"
import { Filesystem } from "@/util/filesystem"

export type InstanceInit = () => Promise<unknown>

export interface InstanceContext {
  directory: string
  worktree: string
  project: Project.Info
  projectGeneration: string
  replayRunID?: string
  git: boolean
  persisted?: boolean
}

export interface InstanceContextAuthority {
  assertActive(): void
}

interface InstanceContextScope {
  value: InstanceContext
  authority: InstanceContextAuthority
}

const storage = Context.create<InstanceContextScope>("instance")
const replay = Context.create<{directory:string;runID:string}>("isolated replay")
export const ProjectReplayContext={
  provide<T>(directory:string,runID:string,fn:()=>T) {
    return replay.provide({directory:Filesystem.resolve(directory),runID},fn)
  },
  current:replay.tryUse,
}

export function assertReplayOwner(directory: string, runID?: string, requested?: string) {
  const owner = replay.tryUse()
  const local = owner && Filesystem.normalizeForCompare(owner.directory) === Filesystem.normalizeForCompare(directory)
    ? owner.runID : undefined
  if (runID !== local || (requested !== undefined && requested !== runID)) {
    throw new Error("A replay project requires its owning execution")
  }
}

export const ProjectInstanceContext = {
  use(): InstanceContext {
    const scope = storage.use()
    scope.authority.assertActive()
    assertReplayOwner(scope.value.project.worktree, scope.value.replayRunID)
    return scope.value
  },
  tryUse(): InstanceContext | undefined {
    const scope = storage.tryUse()
    if (!scope) return undefined
    scope.authority.assertActive()
    assertReplayOwner(scope.value.project.worktree, scope.value.replayRunID)
    return scope.value
  },
}

export function provideProjectInstanceContext<R>(
  value: InstanceContext,
  authority: InstanceContextAuthority,
  fn: () => R,
): R {
  assertReplayOwner(value.project.worktree, value.replayRunID)
  const owner=replay.tryUse()
  const run=()=>storage.provide({ value, authority }, fn)
  if (owner && !value.replayRunID) return replay.without(run)
  return run()
}

export function withoutProjectInstanceContext<R>(fn: () => R): R {
  return storage.without(fn)
}

export function currentProjectDirectory(): string {
  return Filesystem.resolve(ProjectInstanceContext.use().directory)
}
