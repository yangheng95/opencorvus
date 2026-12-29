import { ExitCode } from "../exit"
import { CliValidationTypeError } from "../error"
import { local, t } from "../interactive/i18n"
import { commands } from "../command-info"
import { UI } from "../ui"
import { parseCliPositiveInt } from "./attach-options"
import { cmd } from "./cmd"
import { $ } from "bun"

export function parsePrNumber(raw: unknown): number {
  const parsed = parseCliPositiveInt(raw, "number")
  if (parsed === undefined) {
    throw new CliValidationTypeError(
      local("number requires a positive integer up to 2147483647", "number 需要不超过 2147483647 的正整数"),
    )
  }
  return parsed
}

function fail(message: string) {
  process.exitCode = ExitCode.FAILURE
  UI.error(message)
}

export function allowCheckout(branch: string, count: number, force: boolean) {
  if (force || count === 0) return true
  fail(t("prDiverged", { branch, count }))
  return false
}

export const PrCommand = cmd({
  ...commands.pr,
  builder: (yargs) =>
    yargs
      .positional("number", {
        type: "string",
        coerce: parsePrNumber,
        describe: t("prNumber"),
        demandOption: true,
      })
      .option("force", { type: "boolean", default: false, describe: t("prForce") }),
  async handler(args) {
    const id = parsePrNumber(args.number)
    const { Instance } = await import("@/project/instance")
    const { Project } = await import("@/project/project")
    const cwd = process.cwd()
    if (!Project.isGitRepo(cwd)) return fail(t("prRepo"))
    await Instance.provide({
      directory: cwd,
      persistRegistration: false,
      async fn() {
        if (!Project.isGitRepo(Instance.directory)) return fail(t("prRepo"))
        const branch = "pr/" + id
        const failed = (step: string) => fail(t("prFailed", { id, step }))
        UI.println(t("prStart", { id }))
        const info =
          await $`gh pr view ${id} --json headRefOid,headRepository,headRepositoryOwner,isCrossRepository,headRefName,url`
            .quiet()
            .nothrow()
        if (info.exitCode) return failed("gh pr view")
        const pr = info.json()
        if (!pr?.headRefOid || !pr.url) return failed("gh pr view")
        const ref = "refs/heads/" + branch
        const exists = await $`git show-ref --quiet --verify ${ref}`.quiet().nothrow()
        if (exists.exitCode === 0) {
          // A PR head may not have been fetched. Read it without touching
          // the local branch, and count against the exact head reported by gh.
          const base = pr.url.replace(/\/pull\/\d+\/?$/, ".git")
          const fetched = await $`git fetch --no-tags --no-write-fetch-head ${base} refs/pull/${id}/head`
            .quiet()
            .nothrow()
          if (fetched.exitCode) return failed("git fetch")
          const divergence = await $`git rev-list --count ${pr.headRefOid}..${ref} --`.quiet().nothrow()
          if (divergence.exitCode || !/^\d+$/.test(divergence.text().trim())) return failed("git rev-list")
          if (!allowCheckout(branch, Number(divergence.text().trim()), args.force)) return
        } else if (exists.exitCode !== 1) return failed("git show-ref")

        const result = await $`gh pr checkout ${id} --branch ${branch} ${args.force ? ["--force"] : []}`.nothrow()
        if (result.exitCode) return failed("gh pr checkout")
        if (pr.isCrossRepository) {
          const owner = pr.headRepositoryOwner?.login
          const repo = pr.headRepository?.name
          if (!owner || !repo || !pr.headRefName) return failed("gh pr view")
          const remotes = await $`git remote`.quiet().nothrow()
          if (remotes.exitCode) return failed("git remote")
          if (!remotes.text().trim().split(/\r?\n/).includes(owner)) {
            const url = new URL("/" + owner + "/" + repo + ".git", pr.url).href
            const added = await $`git remote add ${owner} ${url}`.nothrow()
            if (added.exitCode) return failed("git remote add")
          }
          const upstream = owner + "/" + pr.headRefName
          const tracking =
            await $`git fetch --no-tags ${owner} refs/heads/${pr.headRefName}:refs/remotes/${upstream}`.nothrow()
          if (tracking.exitCode) return failed("git fetch " + owner)
          const linked = await $`git branch --set-upstream-to=${upstream} ${branch}`.nothrow()
          if (linked.exitCode) return failed("git branch --set-upstream-to")
        }
        UI.println(t("prSuccess", { id, branch }))
      },
    })
  },
})
