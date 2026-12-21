import { local } from "../interactive/i18n"
import path from "path"
import open from "open"
import { Filesystem } from "../../util/filesystem"
import * as prompts from "@clack/prompts"
import { map, pipe, sortBy, values } from "remeda"
import { UI } from "../ui"
import { ModelsDev } from "../../provider/models"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { $ } from "bun"
import { parseGitHubRemote } from "./github-format"
import { WORKFLOW_FILE } from "./github-events"

export async function installGithubAgent() {
  await Instance.provide({
    directory: process.cwd(),
    async fn() {
      {
        UI.empty()
        prompts.intro(local("Install GitHub agent", "安装 GitHub 助手"))
        const app = await getAppInfo()
        await installGitHubApp()

        const providers = await ModelsDev.get()

        const provider = await promptProvider()
        const model = await promptModel()
        //const key = await promptKey()

        await addWorkflowFiles()
        printNextSteps()

        function printNextSteps() {
          let step2
          if (provider === "amazon-bedrock") {
            step2 =
              "Configure OIDC in AWS - https://docs.github.com/en/actions/how-tos/security-for-github-actions/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services"
          } else {
            step2 = [
              `    2. Add the following secrets in org or repo (${app.owner}/${app.repo}) settings`,
              "",
              ...providers[provider].env.map((e) => `       - ${e}`),
            ].join("\n")
          }

          prompts.outro(
            [
              "Next steps:",
              "",
              `    1. Commit the \`${WORKFLOW_FILE}\` file and push`,
              step2,
              "",
              "    3. Go to a GitHub issue and comment `/oc summarize` to see the agent in action",
              "",
              "   Learn more about the GitHub agent - https://opencorvus.ai/docs/operations/github-action/",
            ].join("\n"),
          )
        }

        async function getAppInfo() {
          if (!Project.isGitRepo(Instance.directory)) {
            prompts.log.error(
              local(
                `Could not find git repository. Please run this command from a git repository.`,
                `未找到 Git 仓库，请在仓库内执行。`,
              ),
            )
            throw new UI.CancelledError()
          }

          // Get repo info
          const info = (await $`git remote get-url origin`.quiet().nothrow().text()).trim()
          const parsed = parseGitHubRemote(info)
          if (!parsed) {
            prompts.log.error(
              local(
                `Could not find git repository. Please run this command from a git repository.`,
                `未找到 Git 仓库，请在仓库内执行。`,
              ),
            )
            throw new UI.CancelledError()
          }
          return { owner: parsed.owner, repo: parsed.repo, root: Instance.worktree }
        }

        async function promptProvider() {
          const priority: Record<string, number> = {
            opencorvus: 0,
            anthropic: 1,
            openai: 2,
            google: 3,
          }
          let provider = await prompts.select({
            message: local("Select provider", "选择服务商"),
            maxItems: 8,
            options: pipe(
              providers,
              values(),
              sortBy(
                (x) => priority[x.id] ?? 99,
                (x) => x.name ?? x.id,
              ),
              map((x) => ({
                label: x.name,
                value: x.id,
                hint: priority[x.id] === 0 ? "recommended" : undefined,
              })),
            ),
          })

          if (prompts.isCancel(provider)) throw new UI.CancelledError()

          return provider
        }

        async function promptModel() {
          const providerData = providers[provider]!

          const model = await prompts.select({
            message: local("Select model", "选择模型"),
            maxItems: 8,
            options: pipe(
              providerData.models,
              values(),
              sortBy((x) => x.name ?? x.id),
              map((x) => ({
                label: x.name ?? x.id,
                value: x.id,
              })),
            ),
          })

          if (prompts.isCancel(model)) throw new UI.CancelledError()
          return model
        }

        async function installGitHubApp() {
          const s = prompts.spinner()
          s.start(local("Installing GitHub app", "正在安装 GitHub 应用"))

          // Get installation
          const installation = await getInstallation()
          if (installation) return s.stop(local("GitHub app already installed", "已安装 GitHub 应用"))

          // Open browser
          const url = "https://github.com/apps/opencorvus-agent"
          void open(url).catch(() =>
            prompts.log.warn(local(`Could not open browser. Please visit: ${url}`, `无法打开浏览器，请访问 ${url}`)),
          )

          // Wait for installation
          s.message("Waiting for GitHub app to be installed")
          const MAX_RETRIES = 120
          let retries = 0
          do {
            const installation = await getInstallation()
            if (installation) break

            if (retries > MAX_RETRIES) {
              s.stop(
                `Failed to detect GitHub app installation. Make sure to install the app for the \`${app.owner}/${app.repo}\` repository.`,
              )
              throw new UI.CancelledError()
            }

            retries++
            await Bun.sleep(1000)
          } while (true)

          s.stop(local("Installed GitHub app", "已安装 GitHub 应用"))

          async function getInstallation() {
            return await fetch(
              `https://api.opencorvus.ai/get_github_app_installation?owner=${app.owner}&repo=${app.repo}`,
            )
              .then((res) => res.json())
              .then((data) => data.installation)
          }
        }

        async function addWorkflowFiles() {
          const envStr =
            provider === "amazon-bedrock"
              ? ""
              : `\n        env:${providers[provider].env.map((e) => `\n          ${e}: \${{ secrets.${e} }}`).join("")}`

          await Filesystem.write(
            path.join(app.root, WORKFLOW_FILE),
            `name: opencorvus

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]

jobs:
  opencorvus:
    if: |
      contains(github.event.comment.body, ' /oc') ||
      startsWith(github.event.comment.body, '/oc') ||
      contains(github.event.comment.body, ' /opencorvus') ||
      startsWith(github.event.comment.body, '/opencorvus')
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
      pull-requests: read
      issues: read
    steps:
      - name: Checkout repository
        uses: actions/checkout@v7
        with:
          persist-credentials: false

      - name: Run opencorvus
        uses: yangheng95/opencorvus/github@latest${envStr}
        with:
          model: ${provider}/${model}`,
          )

          prompts.log.success(local(`Added workflow file: "${WORKFLOW_FILE}"`, `已添加工作流文件 ${WORKFLOW_FILE}`))
        }
      }
    },
  })
}
