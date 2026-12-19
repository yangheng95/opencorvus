import type { Project } from "./project"
import { Context } from "../util/context"
import { Filesystem } from "@/util/filesystem"

export type InstanceInit = () => Promise<unknown>

export interface InstanceContext {
  directory: string
  worktree: string
  project: Project.Info
  projectGeneration: string
  git: boolean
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

export const ProjectInstanceContext = {
  use(): InstanceContext {
    const scope = storage.use()
    scope.authority.assertActive()
    return scope.value
  },
  tryUse(): InstanceContext | undefined {
    const scope = storage.tryUse()
    if (!scope) return undefined
    scope.authority.assertActive()
    return scope.value
  },
}

export function provideProjectInstanceContext<R>(
  value: InstanceContext,
  authority: InstanceContextAuthority,
  fn: () => R,
): R {
  const owner=replay.tryUse()
  const run=()=>storage.provide({ value, authority }, fn)
  if(owner && Filesystem.resolve(value.project.worktree)!==owner.directory)return replay.without(run)
  return run()
}

export function withoutProjectInstanceContext<R>(fn: () => R): R {
  return storage.without(fn)
}

export function currentProjectDirectory(): string {
  return Filesystem.resolve(ProjectInstanceContext.use().directory)
}
