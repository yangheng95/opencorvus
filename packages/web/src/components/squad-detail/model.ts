import { publicPath, type PublicLocale, type PublicSquadRecord } from "../../content/public-market"
import { publicNumbers } from "../../lib/numbers"

export interface DetailProps {
  locale: PublicLocale
  record: PublicSquadRecord
  archive?: { sha256: string; bytes: number }
}

export function detailModel({ locale, record, archive }: DetailProps, url: URL, site: URL | undefined) {
  const { count } = publicNumbers(locale)
  const detailPath = `/market/${record.identity.namespace}/${record.identity.id}/`
  const displayedPillars = record.pillars
    .map((pillar) => (locale === "zh-cn" ? { code: "代码与产品", work: "知识与业务" }[pillar] : pillar))
    .join(" + ")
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
  const copy =
    locale === "zh-cn"
      ? {
          title: `${record.displayLabel[locale]} · 专家团市场 · OpenCorvus`,
          description: record.description[locale],
          languageHref: publicPath("root", detailPath),
          eyebrow: "使用前检查团队",
          currentSource: "当前数据库发布",
          summary: record.description[locale],
          inspect: "理解安装边界",
          demonstrate: "查看角色如何衔接",
          install: "在 OpenCorvus 中安装",
          installHint:
            "点击后唤起已安装的 OpenCorvus 桌面端；客户端会重新下载并校验这一精确 revision，再由你选择安装 scope。",
          installGetApp: "还没有桌面端？先安装 OpenCorvus",
          installOpening: "已请求打开 OpenCorvus 桌面端。请在客户端里选择项目或用户全局 scope 完成安装。",
          download: "下载这一精确 revision",
          downloadPreparing: "正在校验并接收这一精确 revision…",
          downloadReady: "精确 ZIP 已完整接收，浏览器下载已创建。",
          downloadFailed: "未能下载这一精确 revision。请检查网络后重试。",
          trust: "可信机制",
          revision: "精确 revision",
          identity: "身份",
          version: "版本",
          digest: "能力包 SHA-256",
          digestMeaning:
            "SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）绑定这份目录记录与精确能力包内容。",
          copyDigest: "复制 digest",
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
            "完整投影包含 built-in、default 与 package-owned 引用；能力包自带子集单独列出，不能拿子集冒充全部权限。",
          capabilityFacts: [
            [
              "完整 Skill 投影",
              `${count(record.projectedCapabilities.skills)} 个唯一引用；其中 ${count(record.packageOwnedCapabilities.skills)} 个属于 package-owned 子集`,
            ],
            [
              "完整工具投影",
              `${count(record.projectedCapabilities.tools)} 个唯一引用；其中 ${count(record.packageOwnedCapabilities.tools)} 个属于 package-owned 子集`,
            ],
            [
              "完整 MCP 投影",
              `${count(record.projectedCapabilities.mcp)} 个 server/tool/prompt/resource 引用；其中 ${count(record.packageOwnedCapabilities.mcp)} 个属于 package-owned 子集`,
            ],
            [
              "配置要求",
              `${count(record.configuration.fields)} 个字段 · ${count(record.configuration.required)} 个必填`,
            ],
          ],
          provenanceTitle: "版本与来源",
          provenanceBody:
            "网站导入发布时，会从签名目录指向的精确 ZIP 重建规范化文件树与完整展示事实。客户端安装时仍会再次验证结构、身份与 digest。",
          demoTitle: "角色与依赖说明",
          demoBody:
            "这是绑定当前 package digest 的工作流说明，不是正在执行的 Agent、计时器或语言模型输出。真实执行只发生在 OpenCorvus 客户端中。",
          demoPinned: "演示固定 revision",
          demoEvidence: "每个节点只有在 depends_on 前序证据完成后才具备调度条件；本页面只解释合同，不推进运行状态。",
          proposedTitle: "当前发布状态",
          proposedBody:
            "这份条目属于当前数据库发布；导入器已逐字段核对它与 OpenCorvus 签名目录、精确 ZIP 和内容 digest。签名私钥不会进入生产服务器；第三方发布者身份与独立审核服务尚未开放。",
          installTitle: "安装边界",
          installBody:
            "网页可以把这一精确 revision 交给已安装的 OpenCorvus 客户端，也可以直接流式下载它的内容寻址 ZIP。两条路都不会由网页完成安装或激活：客户端重新下载后会再次校验字节、digest 与结构，并要求明确选择 scope。",
          installSteps: [
            ["01", "网站数据库定位精确 revision，校验 ZIP 字节数与 SHA-256 后交给客户端，或直接开始下载响应"],
            ["02", "客户端导入时重算 digest 并严格验证具体能力包"],
            ["03", "用户明确选择 project 或 user-global scope"],
            ["04", "Manager 原子导入并返回 mutation receipt"],
            ["05", "安装后另行选择专家团，运行时行为才会变化"],
          ],
          dialogTitle: "安装责任边界",
          dialogBody:
            "真正的 scope 选择发生在后续执行导入的 OpenCorvus 客户端。这里仅解释 project/global 的不同，不会自行提交安装。",
          projectScope: "项目 scope",
          projectScopeBody: "只在当前项目目录生效；同 ID 的项目安装覆盖 global 版本。",
          globalScope: "用户全局 scope",
          globalScopeBody: "对当前用户目录可用，但不会自动覆盖项目安装。",
          noBridge:
            "公开网页只能交出单个精确 revision，或完成签名资源包下载；它不会批量安装或激活任何团队。scope 说明用于解释客户端责任，不是可提交的网页表单。",
          close: "关闭",
          guide: "阅读发布与安装边界",
        }
      : {
          title: `${record.displayLabel[locale]} · Expert Squad market · OpenCorvus`,
          description: record.description[locale],
          languageHref: publicPath("zh-cn", detailPath),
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
            ["Agent roster", `${count(record.agents.length)} declared roles`],
            ["Declared workflows", `${count(record.workflows.length)} complete responsibility and dependency graphs`],
            [
              "Full capability projection",
              `${count(record.projectedCapabilities.skills)} Skills · ${count(record.projectedCapabilities.tools)} tools · ${count(record.projectedCapabilities.mcp)} MCP refs`,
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
            [
              "Full Skill projection",
              `${count(record.projectedCapabilities.skills)} unique references; ${count(record.packageOwnedCapabilities.skills)} are the package-owned subset`,
            ],
            [
              "Full tool projection",
              `${count(record.projectedCapabilities.tools)} unique references; ${count(record.packageOwnedCapabilities.tools)} are the package-owned subset`,
            ],
            [
              "Full MCP projection",
              `${count(record.projectedCapabilities.mcp)} server/tool/prompt/resource references; ${count(record.packageOwnedCapabilities.mcp)} are the package-owned subset`,
            ],
            [
              "Configuration",
              `${count(record.configuration.fields)} fields · ${count(record.configuration.required)} required`,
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
  return { locale, record, archiveHref, archiveFilename, installHandoffHref, copy } as const
}

export type DetailModel = ReturnType<typeof detailModel>
