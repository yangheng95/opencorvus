import { Project } from "@/project/project"
import { NotFoundError } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { Context } from "@/util/context"

type PersistedProjectBinding = {
  project: Project.Info
  directory: string
}

const binding = Context.create<PersistedProjectBinding>("persisted-project")

export namespace PersistedProjectContext {
  export function requireRegistered(directory: string): PersistedProjectBinding {
    const resolved = Filesystem.resolve(directory)
    const registered = Project.findByRegisteredDirectory(resolved)
    if (!registered) throw new NotFoundError({ message: `Project not found: ${resolved}` })
    return { project: registered.project, directory: registered.directory }
  }

  export function provide<R>(input: { directory: string; fn: () => R }): R {
    return binding.provide(requireRegistered(input.directory), input.fn)
  }

  export function use(): PersistedProjectBinding {
    return binding.use()
  }

  export function currentProject(): Project.Info {
    return use().project
  }

  export function currentDirectory(): string {
    return use().directory
  }
}
