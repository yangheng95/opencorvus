import { publicPath, type PublicLocale, type PublicSquadRecord } from "../../content/public-market"
import { publicNumbers } from "../../lib/numbers"

export interface DetailProps {
  locale: PublicLocale
  record: PublicSquadRecord
  archive?: { sha256: string; bytes: number }
}

export function detailModel({ locale, record, archive }: DetailProps, url: URL, site: URL | undefined) {
  const detailPath = `/market/${record.identity.namespace}/${record.identity.id}/`
  const archiveHref = `/api/registry/v1/squads/${encodeURIComponent(record.identity.namespace)}/${encodeURIComponent(record.identity.id)}/${encodeURIComponent(record.identity.version)}/${record.identity.digest}/archive`
  const archiveFilename = `${record.identity.id}-${record.identity.version}.zip`
  /*
   * One-click install handoff.
   *
   * The desktop client registers the `opencorvus` scheme and parses this exact route
   * (`opencorvus://expert-squad/install`). It re-downloads the archive itself, refuses a response that
   * redirects or resolves to a different URL, and refuses bytes whose length or SHA-256 differ from the
   * ones named here. So the link must carry the canonical public origin: a request origin behind a
   * TLS-terminating proxy would name a host the client can never reach. A loopback dev server is the
   * one case that may name itself, because it is the origin serving the archive.
   */
  const loopbackRequest = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]"
  const archiveOrigin = loopbackRequest ? url.origin : new URL(site ?? url).origin
  const installHandoffHref = archive
    ? `opencorvus://expert-squad/install?${new URLSearchParams({
        namespace: record.identity.namespace,
        id: record.identity.id,
        version: record.identity.version,
        packageDigest: record.identity.digest,
        archiveSha256: archive.sha256,
        archiveBytes: String(archive.bytes),
        archiveUrl: `${archiveOrigin}${archiveHref}`,
      }).toString()}`
    : null
  const copy = {
    ...detailCopy(locale, record),
    languageHref: publicPath(locale === "zh-cn" ? "root" : "zh-cn", detailPath),
  }
  return { locale, record, archiveHref, archiveFilename, installHandoffHref, copy } as const
}

export function detailCopy(locale: PublicLocale, record: PublicSquadRecord) {
  const { count, englishCount } = publicNumbers(locale)
  const displayedPillars = record.pillars
    .map((pillar) => (locale === "zh-cn" ? { code: "代码与产品", work: "知识与业务" }[pillar] : pillar))
    .join(" + ")
  const referenceFact = (kind: keyof PublicSquadRecord["projectedCapabilities"]) => {
    const total = record.projectedCapabilities[kind]
    const owned = record.packageOwnedCapabilities[kind]
    if (locale === "zh-cn") {
      const reference = kind === "mcp" ? "服务/工具/提示/资源引用" : "唯一引用"
      return `${count(total)} 个${reference}，其中 ${count(owned)} 个属于能力包自带子集`
    }
    const reference = kind === "mcp" ? "server/tool/prompt/resource reference" : "unique reference"
    return `${englishCount(total, reference)}; ${count(owned)} ${owned === 1 ? "is" : "are"} the package-owned subset`
  }
  const copy =
    locale === "zh-cn"
      ? {
          title: `${record.displayLabel[locale]} · 专家团市场 · OpenCorvus`,
          description: record.description[locale],
          eyebrow: "使用前检查团队",
          currentSource: "当前数据库发布",
          summary: record.description[locale],
          inspect: "理解安装边界",
          demonstrate: "查看角色如何衔接",
          install: "在 OpenCorvus 中安装",
          installHint:
            "点击后将打开已安装的 OpenCorvus 桌面端。客户端会重新下载并校验这一精确修订版，再由你选择安装范围。",
          installGetApp: "还没有桌面端？先安装 OpenCorvus",
          installOpening: "已请求打开 OpenCorvus 桌面端。请在客户端选择安装范围（仅当前项目或当前用户的所有项目）并完成安装。",
          download: "下载这一精确修订版",
          downloadPreparing: "正在校验并接收这一精确修订版…",
          downloadReady: "已完整接收这一修订版的 ZIP 文件，浏览器已开始下载。",
          downloadFailed: "未能下载这一精确修订版。请检查网络后重试。",
          trust: "可信机制",
          revision: "精确修订版",
          identity: "身份",
          version: "版本",
          digest: "能力包 SHA-256 摘要",
          digestMeaning:
            "SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）绑定这份目录记录与精确能力包内容。",
          copyDigest: "复制摘要",
          copied: "已复制",
          copyFailed: "无法复制，请选中上方摘要并手动复制。",
          tabs: ["概览", "Agent 与工作流", "能力与权限", "版本与来源", "安装要求"],
          overviewTitle: "适用场景",
          overviewBody: record.selectorSummary[locale],
          facts: [
            ["产品支柱", displayedPillars],
            ["Agent 阵容", `${count(record.agents.length)} 个声明角色`],
            ["声明工作流", `${count(record.workflows.length)} 条完整职责与依赖图`],
            [
              "完整能力投影",
              `${count(record.projectedCapabilities.skills)} 项 Skill · ${count(record.projectedCapabilities.tools)} 项工具 · ${count(record.projectedCapabilities.mcp)} 项 MCP 引用`,
            ],
          ],
          agentsTitle: "角色与职责",
          agentsBody:
            "以下阵容来自这一精确能力包。每个 Agent 的身份与基础角色都会进入实际运行；头像、评分或人设不参与选择。",
          workflowTitle: "工作流与交接",
          workflowBody:
            "下图展示每一步由谁负责、依赖哪一步完成。它解释团队的协作契约，不是正在执行的任务进度，也不会在网页上排程 Agent。",
          capabilitiesTitle: "能力范围",
          capabilitiesBody:
            "完整投影包含内置、默认与能力包自带引用。下方单独列出能力包自带子集，方便你区分自带能力与全部权限。",
          capabilityFacts: [
            ["完整 Skill 投影", referenceFact("skills")],
            ["完整工具投影", referenceFact("tools")],
            ["完整 MCP 投影", referenceFact("mcp")],
            [
              "配置要求",
              `${count(record.configuration.fields)} 个字段 · ${count(record.configuration.required)} 个必填`,
            ],
          ],
          provenanceTitle: "版本与来源",
          provenanceBody:
            "网站导入发布内容时，会从签名目录指定的 ZIP 文件重建规范化文件树和完整的展示信息。客户端安装时会再次验证结构、身份与摘要。",
          demoTitle: "角色与依赖说明",
          demoBody:
            "本演示根据当前能力包的内容摘要锁定工作流，仅展示角色和依赖关系。实际的 Agent 运行、计时和语言模型输出都发生在 OpenCorvus 客户端中。",
          demoPinned: "演示固定修订版",
          demoEvidence: "每个节点只有在 depends_on 前序证据完成后才具备调度条件；本页面只解释合同，不推进运行状态。",
          proposedTitle: "当前发布状态",
          proposedBody:
            "该条目属于数据库当前发布的版本。导入器已对照 OpenCorvus 签名目录、对应的 ZIP 文件和内容摘要逐项核验。签名私钥不会进入生产服务器。第三方发布者身份与独立审核服务尚未开放。",
          installTitle: "安装边界",
          installBody:
            "网页可以将这一精确修订版交给已安装的 OpenCorvus 客户端，也可以直接流式下载按内容寻址的 ZIP 文件。网页不会安装或激活专家团。客户端重新下载后会再次校验字节、摘要与结构，并要求你明确选择安装范围。",
          installSteps: [
            ["01", "网站在数据库中定位精确修订版，校验 ZIP 字节数与 SHA-256 后交给客户端或开始下载"],
            ["02", "客户端导入时重新计算摘要并严格验证所选能力包"],
            ["03", "选择安装范围（仅当前项目或当前用户的所有项目）"],
            ["04", "Manager 以原子方式导入并返回变更回执"],
            ["05", "安装后另行选择专家团，运行时行为才会变化"],
          ],
          dialogTitle: "安装责任边界",
          dialogBody:
            "请在 OpenCorvus 客户端导入时选择安装范围。这里仅说明项目安装与用户全局安装的区别，网页不会提交安装请求。",
          scopeLabel: "安装范围说明",
          scopePrompt: "请在客户端明确选择安装范围",
          projectScope: "项目安装范围",
          projectScopeBody: "只在当前项目目录生效。如果能力包标识相同，项目安装优先于全局安装。",
          globalScope: "用户全局安装范围",
          globalScopeBody: "适用于当前用户的所有项目，已有的项目安装仍然优先。",
          noBridge:
            "公开网页只能移交单个精确修订版或下载已签名的资源包。批量安装和激活均无法在网页上完成。",
          close: "关闭",
          guide: "阅读发布与安装边界",
        }
      : {
          title: `${record.displayLabel[locale]} · Expert Squad market · OpenCorvus`,
          description: record.description[locale],
          eyebrow: "Inspect the team before use",
          currentSource: "Active database publication",
          summary: record.description[locale],
          inspect: "Understand the install boundary",
          demonstrate: "See how responsibilities connect",
          install: "Install in OpenCorvus",
          installHint:
            "Opens the installed OpenCorvus desktop app. The client re-downloads and re-verifies this exact revision, then asks you for an install scope.",
          installGetApp: "No desktop app yet? Install OpenCorvus first",
          installOpening:
            "OpenCorvus was asked to open. Choose project or user-global scope in the client to finish the install.",
          download: "Download this exact revision",
          downloadPreparing: "Verifying and receiving this exact revision…",
          downloadReady: "The exact ZIP was received in full and the browser download was created.",
          downloadFailed: "This exact revision could not be downloaded. Check your connection and try again.",
          trust: "Trust model",
          revision: "Exact revision",
          identity: "Identity",
          version: "Version",
          digest: "Package SHA-256",
          digestMeaning:
            "SHA-256 (Secure Hash Algorithm 256-bit) binds this catalog record to the exact package content.",
          copyDigest: "Copy digest",
          copied: "Copied",
          copyFailed: "Copy failed. Select the digest above and copy it manually.",
          tabs: ["Overview", "Agents & workflow", "Capabilities", "Versions & provenance", "Install requirements"],
          overviewTitle: "Intended scope",
          overviewBody: record.selectorSummary[locale],
          facts: [
            ["Product pillars", displayedPillars],
            ["Agent roster", englishCount(record.agents.length, "declared role")],
            ["Declared workflows", englishCount(record.workflows.length, "complete responsibility and dependency graph")],
            [
              "Full capability projection",
              `${englishCount(record.projectedCapabilities.skills, "Skill")} · ${englishCount(record.projectedCapabilities.tools, "tool")} · ${englishCount(record.projectedCapabilities.mcp, "MCP ref")}`,
            ],
          ],
          agentsTitle: "Roles and ownership",
          agentsBody:
            "This roster comes from the exact package. Agent identity and base role participate in the real runtime; avatars, ratings, and personas do not influence selection.",
          workflowTitle: "Workflow and handoffs",
          workflowBody:
            "The graph shows who owns each step and which earlier result it depends on. It explains the team's collaboration contract; it is not live task progress and does not schedule Agents from the page.",
          capabilitiesTitle: "Capability scope",
          capabilitiesBody:
            "The full projection includes built-in, default, and package-owned references. The package-owned subset is disclosed separately and never presented as the complete permission surface.",
          capabilityFacts: [
            ["Full Skill projection", referenceFact("skills")],
            ["Full tool projection", referenceFact("tools")],
            ["Full MCP projection", referenceFact("mcp")],
            [
              "Configuration",
              `${englishCount(record.configuration.fields, "field")} · ${count(record.configuration.required)} required`,
            ],
          ],
          provenanceTitle: "Version and provenance",
          provenanceBody:
            "During publication import, the website reconstructs the canonical file tree and complete display facts from the exact ZIP referenced by the signed catalog. The local Manager validates shape, identity, topology, and digest again during install.",
          demoTitle: "Role and dependency walkthrough",
          demoBody:
            "This workflow explanation is pinned to the current package digest. It is not a running Agent session, timer, or generated language-model output. Real execution occurs in the OpenCorvus client.",
          demoPinned: "Walkthrough pinned revision",
          demoEvidence:
            "A node becomes schedulable only after its depends_on evidence is terminal. This page explains that contract and does not advance runtime state.",
          proposedTitle: "Current publication status",
          proposedBody:
            "This record belongs to the active database publication. The importer checked it field by field against the OpenCorvus-signed catalog, exact ZIP, and content digest. The signing private key never reaches the production server; third-party publisher identity and independent review services are not open yet.",
          installTitle: "Install boundary",
          installBody:
            "The page can hand this exact revision to an installed OpenCorvus client, or stream its content-addressed ZIP. Neither path installs or activates a team from the web: the client re-downloads the archive, re-verifies its bytes, digest, and shape, and requires an explicit scope.",
          installSteps: [
            [
              "01",
              "Resolve the exact revision in the website database, verify ZIP bytes and SHA-256, then hand it to the client or start the download response",
            ],
            ["02", "Recompute the digest and strictly validate the selected package during client import"],
            ["03", "Require the operator to choose project or user-global scope"],
            ["04", "Import atomically through the Manager and return a mutation receipt"],
            ["05", "Select the installed Squad separately before the active profile changes"],
          ],
          dialogTitle: "Install handoff boundary",
          dialogBody:
            "The OpenCorvus client owns the real scope choice when a later import is performed. This page only explains project and global behavior and does not submit an install itself.",
          scopeLabel: "Install scope explanation",
          scopePrompt: "The client requires an explicit scope",
          projectScope: "Project scope",
          projectScopeBody:
            "Applies only inside the current project; the same package ID overrides a global installation.",
          globalScope: "User-global scope",
          globalScopeBody: "Available to the current user, but never silently overrides a project installation.",
          noBridge:
            "The public page hands over one exact revision, or completes a signed bundle download. It never batch-installs or activates a team. The scope explanation describes client responsibility; it is not a web form that can be submitted.",
          close: "Close",
          guide: "Read publishing and install boundaries",
        }
  return copy
}

export type DetailModel = ReturnType<typeof detailModel>
