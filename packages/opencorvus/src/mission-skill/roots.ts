import path from "node:path"
import { mkdir } from "node:fs/promises"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"

export namespace MissionSkillRoots {
  export type Source = "global" | "project"

  export const RootError = NamedError.create(
    "MissionSkillRootError",
    z.object({
      message: z.string(),
      reason: z.enum(["overlapping_roots", "outside_canonical_roots", "directory_collision"]),
    }),
  )

  export function global() {
    return path.join(Global.Path.config, "mission-skills")
  }

  export function project() {
    return path.join(Instance.directory, ".opencorvus", "mission-skills")
  }

  export function all() {
    const roots = [path.resolve(global()), path.resolve(project())] as const
    if (Filesystem.overlaps(roots[0], roots[1])) {
      throw new RootError({
        reason: "overlapping_roots",
        message: `Canonical Mission Skill roots must not overlap: global=${JSON.stringify(roots[0])}, project=${JSON.stringify(roots[1])}`,
      })
    }
    return roots
  }

  export function source(location: string): Source {
    const target = path.resolve(location)
    const [globalRoot, projectRoot] = all()
    if (Filesystem.contains(globalRoot, target)) return "global"
    if (Filesystem.contains(projectRoot, target)) return "project"
    throw new RootError({
      reason: "outside_canonical_roots",
      message: `Mission Skill location is outside canonical roots: ${location}`,
    })
  }

  export async function ensure(source: Source) {
    const [globalRoot, projectRoot] = all()
    const target = source === "global" ? globalRoot : projectRoot
    try {
      await mkdir(target, { recursive: true })
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
      if (code === "EEXIST" || code === "ENOTDIR") {
        throw new RootError(
          {
            reason: "directory_collision",
            message: `Cannot create Mission Skill directory because a non-directory entry exists at or above ${target}`,
          },
          { cause: error },
        )
      }
      throw error
    }
    return target
  }

  export function owns(location: string) {
    const target = path.resolve(location)
    return all().some((root) => Filesystem.contains(root, target))
  }
}
