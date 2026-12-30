import type { Project } from "./project"
import { type InstanceContext as Context, type InstanceInit } from "./instance-context"

type StateFactory = <S>(
  init: () => S,
  dispose: ((state: Awaited<S>) => Promise<void>) | undefined,
  label: string,
) => (() => S) & {
  reset(): Promise<void>
  resetAll(): Promise<void>
}

export class ProjectAdmissionClosedError extends Error {
  readonly projectID: string
  constructor(projectID: string) {
    super(`Project ${projectID} instance admission is closed during deletion`)
    this.name = "ProjectAdmissionClosedError"
    this.projectID = projectID
  }
}

export type ProjectAdmissionResult<R> =
  | { admitted: true; value: Awaited<R> }
  | { admitted: false; reason: "process_closing" | "project_closing" }

export type ActiveInstanceInput<R> = {
  replayRunID?: string
  directory: string
  signal?: AbortSignal
  /** Cached cleanup identity or the default initialized runtime authority. */
  admission?: "identity" | "runtime"
  /** A periodic probe may treat process drain as an unavailable owner. */
  ifProcessClosing?: "decline"
  /** A background timer or detached abort callback may treat project-deletion admission closure as unavailable. */
  ifProjectClosing?: "decline"
  fn: () => R
  projectDeletionAdmission?: ProjectDeletionAdmission
}

export type InstanceApi = {
  /** signal cancels waits for lease admission; an admitted callback and its
   * owned preparation/settlement still finish before the lease closes. */
  provide<R>(input: {
    directory: string
    replayRunID?: string
    persistRegistration?: boolean
    requireRegistered?: boolean
    init?: InstanceInit
    signal?: AbortSignal
    fn: () => R
  }): Promise<R>
  /** Scheduled or background execution that treats project/process admission closure as a typed decline. */
  tryProvide<R>(input: {
    directory: string
    replayRunID?: string
    persistRegistration?: boolean
    requireRegistered?: boolean
    init?: InstanceInit
    signal?: AbortSignal
    fn: () => R
  }): Promise<ProjectAdmissionResult<R>>
  provideProjectIdentity<R>(input: {
    directory: string
    persistRegistration?: boolean
    signal?: AbortSignal
    fn: () => R
  }): Promise<R>
  /** Scheduled or background identity scan that treats project/process admission closure as a typed decline. */
  tryProvideProjectIdentity<R>(input: {
    directory: string
    persistRegistration?: boolean
    signal?: AbortSignal
    fn: () => R
  }): Promise<ProjectAdmissionResult<R>>
  /** Retain each encountered identity until this multi-stage operation settles. */
  withRetainedProjectIdentities<R>(input: { directories: readonly string[]; fn: () => Promise<R> }): Promise<R>
  tryProvideActive<R>(input: ActiveInstanceInput<R>): Promise<Awaited<R> | undefined>
  forEachActive(input: {
    ifProcessClosing?: "decline"
    fn: () => void | Promise<void>
  }): Promise<"completed" | "declined">
  closeProjectAdmission(input: { projectID: string; directories: string[] }): Promise<ProjectDeletionAdmission>
  disposeProjectEntries(projectID: string, inactivityTimeoutMilliseconds?: number): Promise<void>
  readonly directory: string
  readonly worktree: string
  readonly project: Project.Info
  readonly projectGeneration: string
  current(): Context | undefined
  ensureRegistered(): Promise<Context>
  refresh(directory?: string): Promise<Context>
  containsPath(filepath: string): boolean
  state: StateFactory
  dispose(): Promise<void>
  disposeAll(): Promise<void>
  acquireProcessSettlementGate(): Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> }
  converge(input: { maximumRetained: number }): Promise<InstanceCacheConvergence>
  scheduleConvergence(input: { maximumRetained: number }): void
}

export interface ProjectDeletionAdmission extends Disposable {
  readonly projectID: string
}

export interface InstanceCacheConvergence {
  maximumRetained: number
  retained: number
  active: number
  disposed: string[]
  failures?: Array<{ directory: string; message: string }>
}
