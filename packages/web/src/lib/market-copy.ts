import { publicPath, type PublicLocale } from "../content/public-market"
import { publicNumbers } from "./numbers"
import type { WebsitePublicationSummary } from "./website-registry-contract"

/** A missing record is a successful registry read. Only read failures are outages. */
export async function marketPage<T extends object>(
  locale: PublicLocale,
  response: ResponseInit & { headers: Headers },
  read: () => Promise<T>,
) {
  try {
    return { page: await read() }
  } catch {
    response.status = 503
    response.statusText = "Service Unavailable"
    response.headers.set("Cache-Control", "no-store")
    return { error: marketUnavailable(locale) }
  }
}

function marketUnavailable(locale: PublicLocale) {
  return locale === "zh-cn"
    ? {
        title: "专家团市场暂时不可用",
        description: "暂时无法读取专家团目录，请稍后再试。",
        reload: "重新加载",
      }
    : {
        title: "Expert Squad Market temporarily unavailable",
        description: "We couldn't load the catalog. Please try again in a moment.",
        reload: "Reload page",
      }
}

export function downloadTransportError(locale: PublicLocale) {
  return locale === "zh-cn"
    ? "暂时无法获取发布文件。请检查网络连接后重试。"
    : "The publication files are temporarily unavailable. Check your connection and try again."
}

export function marketCopy(locale: PublicLocale, size: number, publication: WebsitePublicationSummary) {
  const { count } = publicNumbers(locale)
  return locale === "zh-cn"
    ? {
        title: "专家团市场 · OpenCorvus",
        description: "按任务适配度、角色、工作流和精确版本选择 OpenCorvus 专家团，并下载经过签名验证的完整资源包。",
        languageHref: publicPath("root", "/market/"),
        eyebrow: "当前数据库发布",
        heading: "专家团市场",
        lead: `这里展示当前数据库发布中的全部 ${count(size)} 个专家团。每个条目都从签名资源包的精确 ZIP 内容重建并核对，说明适用场景、角色、工作流与版本。`,
        bundleKicker: "精确 / 来源 / 修订",
        bundleTitle: `${count(publication.total)} 个资源，一份经过验证的完整包`,
        bundleBody:
          "网页会先验证 OpenCorvus 发布签名、发布版本、过期时间与资源计数，再启用下载；ZIP 到达浏览器后还会重算 SHA-256。下载不会安装或激活任何团队。",
        downloadAll: `下载全部 ${count(publication.total)} 个专家团资源`,
        downloadAllNote: `其中 ${count(publication.embeddedAlreadyAvailable)} 个已经内置于客户端，${count(publication.bundledMarketImportable)} 个可由客户端导入。`,
        enhance: "启用 JavaScript 并完成加载后可搜索、筛选和下载。下方目录与详情链接可直接浏览。",
        expired: "发布已过期或目录已更新。请刷新页面获取最新版本。",
        storage: "无法访问本地存储，无法验证发布版本。请允许存储后重试。",
        retry: "重试下载",
        trust: "查看可信机制",
        downloadPreparing: "正在读取当前签名发布…",
        downloadVerifying: "正在校验资源包字节与 SHA-256…",
        downloadReady: "签名目录与内容寻址资源包已经匹配。",
        downloadUnavailable: "发布签名、版本或资源摘要未通过验证。下载已停止。",
        chooseTitle: "三步判断适配度",
        chooseSteps: [
          ["01 · 看选择说明", "先确认当前结果是否落在团队边界内，而不是只看名称。"],
          ["02 · 看责任与顺序", "检查需要哪些专家、如何交接，以及哪里会独立复核。"],
          ["03 · 看精确版本", "版本和 digest 共同标识内容；相似名称不能替代同一 revision。"],
        ],
        search: "搜索全部专家团",
        placeholder: "名称或使用场景",
        filter: "按工作类型筛选",
        all: "全部",
        code: "代码与产品",
        work: "知识与业务",
        multi: "跨领域",
        identityTitle: "关于 identity 与 digest",
        identityBody:
          "名称帮助人理解，namespace / id / version / digest 帮助系统确认拿到的是哪一份内容。点击条目可查看完整角色与工作流。",
        snapshot: "全部条目 · 精确事实",
        suffix: "个团队",
        singularSuffix: "个团队",
        agents: "个 Agent",
        singularAgent: "个 Agent",
        workflows: "条工作流",
        singularWorkflow: "条工作流",
        emptyTitle: "没有符合条件的专家团",
        emptyBody: "清空搜索或选择其他工作类型；目录不会用相似名称代替精确身份。",
      }
    : {
        title: "Expert Squad market · OpenCorvus",
        description:
          "Choose an OpenCorvus Expert Squad by task fit, roles, workflow, and exact revision, then download the verified signed resource bundle.",
        languageHref: publicPath("zh-cn", "/market/"),
        eyebrow: "Active database publication",
        heading: "Expert Squad market",
        lead: `This page presents all ${count(size)} Expert Squads in the active database publication. Every record is reconstructed and checked against its exact ZIP in the signed bundle, then presented with fit, roles, workflow, and version.`,
        bundleKicker: "Exact / source / revision",
        bundleTitle: `${count(publication.total)} resources, one verified bundle`,
        bundleBody:
          "The page verifies the OpenCorvus publication signature, publication version, expiry, and resource counts before enabling download. It recomputes SHA-256 after the ZIP reaches the browser. Downloading never installs or activates a team.",
        downloadAll: `Download all ${count(publication.total)} Expert Squad resources`,
        downloadAllNote: `${count(publication.embeddedAlreadyAvailable)} are already embedded in the client and ${count(publication.bundledMarketImportable)} can be imported by the client.`,
        enhance: "Search, filters and downloads require JavaScript. Browse the full catalog and detail links below.",
        expired: "This publication has expired or changed. Refresh the page to get the current version.",
        storage: "Local storage is unavailable. Allow storage and retry to verify the publication version.",
        retry: "Retry download",
        trust: "Read the trust model",
        downloadPreparing: "Reading the current signed publication…",
        downloadVerifying: "Verifying bundle bytes and SHA-256…",
        downloadReady: "The signed catalog matches the content-addressed bundle.",
        downloadUnavailable:
          "The publication signature, version or resource digest failed verification. Download stopped.",
        chooseTitle: "Three checks before choosing",
        chooseSteps: [
          [
            "01 · Read the selector",
            "Confirm that the requested outcome falls inside the team's boundary instead of choosing by name.",
          ],
          [
            "02 · Inspect ownership and order",
            "See which specialists are required, how they hand off work, and where independent review occurs.",
          ],
          [
            "03 · Check the exact revision",
            "Version and digest identify the content together. A similar name cannot substitute for the same revision.",
          ],
        ],
        search: "Search all Expert Squads",
        placeholder: "Name or use case",
        filter: "Filter by work type",
        all: "All",
        code: "Code and product",
        work: "Knowledge and operations",
        multi: "Cross-domain",
        identityTitle: "Why show identity and digest?",
        identityBody:
          "Names help people understand. namespace / id / version / digest let the system prove which content it received. Open a record to inspect the complete roles and workflow.",
        snapshot: "All records · exact facts",
        suffix: "teams",
        singularSuffix: "team",
        agents: "Agents",
        singularAgent: "Agent",
        workflows: "workflows",
        singularWorkflow: "workflow",
        emptyTitle: "No Expert Squads match these conditions",
        emptyBody: "Clear the search or choose another work type. Similar names never substitute for exact identity.",
      }
}
