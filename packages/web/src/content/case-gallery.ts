import type { PublicLocale } from "./public-market"

export type GalleryCaseID = "dev" | "copywriting" | "office" | "research" | "kline"

export type GalleryVideoChapter = {
  readonly time: string
  readonly seconds: number
  readonly label: string
}

export type GalleryContrastItem = {
  readonly tone: "before" | "evolved" | "after"
  readonly label: string
  readonly text: string
}

export type GalleryCaseEntry = {
  readonly id: GalleryCaseID
  readonly domain: string
  readonly mechanism: string
  readonly tabTitle: string
  readonly tabHint: string
  readonly title: string
  readonly summary: string
  readonly workspace: string
  readonly assetKind: string
  readonly assetName: string
  readonly commitShort: string
  readonly duration: string
  readonly video: {
    readonly src: string
    readonly poster: string
    readonly posterAlt: string
    readonly zhTrack: string
    readonly enTrack: string
    readonly ariaLabel: string
    readonly chapters: readonly GalleryVideoChapter[]
  }
  readonly contrast: readonly GalleryContrastItem[]
  readonly primaryLink: { readonly label: string; readonly href: string }
  readonly secondaryLink: { readonly label: string; readonly href: string }
}

/**
 * Five 3-minute real self-evolution (Recursive Self-Improvement, RSI) demos across
 * engineering, copywriting, office operations, research, and K-line investing.
 * Every asset name, commit hash, exit code, and chapter timestamp matches the
 * verified recording manifests captured against live openai/gpt-6.1-sol runs.
 */
export function galleryCases(locale: PublicLocale): readonly GalleryCaseEntry[] {
  const zh = locale === "zh-cn"
  const algoHref = zh ? "/zh-cn/concepts/self-evolution-algorithm/" : "/concepts/self-evolution-algorithm/"
  const marketHref = zh ? "/zh-cn/market/" : "/market/"
  const blogHref = zh ? "/zh-cn/blog/" : "/blog/"

  return [
    {
      id: "dev",
      domain: zh ? "软件开发" : "Engineering",
      mechanism: zh ? "项目技能沉淀" : "Skill Crystallization",
      tabTitle: zh ? "软件开发" : "Engineering",
      tabHint: zh ? "发版门禁四文件同步技能" : "Release sync skill",
      title: zh
        ? "两次发版踩同一个坑，沉淀出项目技能后新会话主动调用"
        : "Two failed release checks crystallized into a reusable project skill",
      summary: zh
        ? "在模拟订单服务仓库 order-api-release 中，将隔离观察窗调低为 2 轮 / 1 信号 / 0 小时。v2.4.0 与 v2.4.1 连续两轮触发迁移清单与版本号失配后，工作台弹出主动提醒并经 Stage-2 Gateway 沉淀为项目级技能；全新 v2.5.0 会话首个工具调用即主动加载该技能。"
        : "In the simulated order-api-release repo with isolated thresholds lowered to 2 runs / 1 signal / 0h, two consecutive migration and version mismatches trigger a proactive reminder and Stage-2 Gateway skill creation. A fresh v2.5.0 session loads the new skill on its very first tool call.",
      workspace: "order-api-release",
      assetKind: zh ? "沉淀技能" : "Evolved skill",
      assetName: "订单服务新增迁移后的发布包同步与验收",
      commitShort: "d54358e2",
      duration: "3:12",
      video: {
        src: "/media/demos/rsi-dev.mp4",
        poster: "/media/demos/rsi-dev-poster.png",
        posterAlt: zh
          ? "OpenCorvus 软件开发自进化实录封面：右侧展示沉淀出的发版同步技能 Unified Diff、触发证据与已学会的能力"
          : "OpenCorvus engineering self-evolution demo showing the crystallized release-sync skill Unified Diff and learned capability card",
        zhTrack: "/media/demos/rsi-dev-zh.vtt",
        enTrack: "/media/demos/rsi-dev-en.vtt",
        ariaLabel: zh
          ? "软件开发领域 3 分钟真实自进化实录视频（order-api-release）"
          : "3-minute engineering self-evolution demo video (order-api-release)",
        chapters: [
          { time: "0:04", seconds: 3.5, label: zh ? "仓库与低阈值设置" : "Repo & thresholds" },
          { time: "0:28", seconds: 27.6, label: zh ? "两次发版首检失败" : "Two failed checks" },
          { time: "1:13", seconds: 72.6, label: zh ? "提醒 → 网关沉淀技能" : "Prompt → Gateway skill" },
          { time: "1:56", seconds: 115.9, label: zh ? "核对 Diff 与回退入口" : "Diff & rollback check" },
          { time: "2:18", seconds: 137.5, label: zh ? "新会话主动加载实测" : "New chat loads skill" },
        ],
      },
      contrast: zh
        ? [
            {
              tone: "before",
              label: "进化前 · 反复踩坑",
              text: "v2.4.0 与 v2.4.1 首轮运行 npm run check:release 均以 exit 1 失败，每次都需要排查迁移清单、版本号和摘要后再返工。",
            },
            {
              tone: "evolved",
              label: "自进化 · 透明沉淀",
              text: "Gateway 实时流式沉淀技能（Git d54358e2），完整展示 Unified Git Diff；内置系统工具默认受保护，支持随时停用或一键回退。",
            },
            {
              tone: "after",
              label: "进化后 · 实测验证",
              text: "全新 v2.5.0 会话首步即自动调用该技能；在移除项目强制先失败预检的对照条件下，一次同步全部四处产物并首检通过（exit 0）。",
            },
          ]
        : [
            {
              tone: "before",
              label: "Before evolution",
              text: "Both v2.4.0 and v2.4.1 failed their first npm run check:release (exit 1) before fixing migration lists, versions, and SHA-256 digests.",
            },
            {
              tone: "evolved",
              label: "Evolved asset",
              text: "Stage-2 Gateway crystallized a project skill (Git d54358e2) with an auditable Unified Diff, protected built-in tools, and one-click rollback.",
            },
            {
              tone: "after",
              label: "Measured after",
              text: "A fresh v2.5.0 chat loaded the skill as its first tool call; without the forced preflight fail rule, it synced all 4 release artifacts and passed on try 1.",
            },
          ],
      primaryLink: { label: zh ? "查看自进化算法与门禁架构" : "Read self-evolution architecture", href: algoHref },
      secondaryLink: { label: zh ? "浏览更多技术案例复盘" : "Read archived build stories", href: blogHref },
    },

    {
      id: "copywriting",
      domain: zh ? "营销文案" : "Copywriting",
      mechanism: zh ? "品牌红线技能" : "Brand-Rule Skill",
      tabTitle: zh ? "营销文案" : "Copywriting",
      tabHint: zh ? "零 AI 味一次过审成稿" : "First-pass brand copy",
      title: zh
        ? "两版发布公告连踩编辑红线，学会品牌规范后 v3.4 一次过审零返工"
        : "Two rejected launch drafts become a brand skill—v3.4 passes on the first try",
      summary: zh
        ? "在模拟产品内容库 nova-brand-copy 中，v3.2 与 v3.3 发布公告首稿接连漏写行动块与「已知限制」被审校脚本打回。经自进化沉淀 nova-release-announcement 技能后，仓库配置零改动，全新 v3.4 会话首次运行审校即 4 项全绿通过。"
        : "In nova-brand-copy, v3.2 and v3.3 drafts both failed editorial linting on missing CTAs and known-limits sections. After evolving nova-release-announcement with zero repo config edits, a fresh v3.4 session passed all 4 brand checks on its very first run.",
      workspace: "nova-brand-copy",
      assetKind: zh ? "沉淀技能" : "Evolved skill",
      assetName: "nova-release-announcement",
      commitShort: "3c8a7978",
      duration: "3:05",
      video: {
        src: "/media/demos/rsi-copywriting.mp4",
        poster: "/media/demos/rsi-copywriting-poster.png",
        posterAlt: zh
          ? "OpenCorvus 营销文案自进化实录封面：展示一次过审的 Nova Studio v3.4 发布公告预览，含精确数据与已知限制段"
          : "OpenCorvus copywriting self-evolution demo showing the rendered v3.4 launch announcement that passed all 4 editorial checks on try 1",
        zhTrack: "/media/demos/rsi-copywriting-zh.vtt",
        enTrack: "/media/demos/rsi-copywriting-en.vtt",
        ariaLabel: zh
          ? "营销文案领域 3 分钟真实自进化实录视频（nova-brand-copy）"
          : "3-minute copywriting self-evolution demo video (nova-brand-copy)",
        chapters: [
          { time: "0:04", seconds: 3.5, label: zh ? "内容库与学习窗口" : "Content repo & policy" },
          { time: "0:28", seconds: 27.6, label: zh ? "v3.2 / v3.3 审校打回" : "v3.2 & v3.3 rejections" },
          { time: "1:14", seconds: 73.7, label: zh ? "主动提醒 → 沉淀规范" : "Reminder → brand skill" },
          { time: "2:10", seconds: 129.7, label: zh ? "v3.4 首步加载技能" : "v3.4 loads skill first" },
          { time: "2:35", seconds: 154.9, label: zh ? "首跑 PASS 与成稿预览" : "1st-run PASS & preview" },
        ],
      },
      contrast: zh
        ? [
            {
              tone: "before",
              label: "进化前 · 0/2 首审通过",
              text: "v3.2 漏写双段行动块，v3.3 漏写独立「## 已知限制」段，两版首稿均以 exit 1 被 lint-copy.mjs 拦截后返工。",
            },
            {
              tone: "evolved",
              label: "自进化 · 品牌技能",
              text: "沉淀项目技能 nova-release-announcement（Git 3c8a7978），固化事实库核对、禁词回避与结构自检流程，不改任何仓库规则。",
            },
            {
              tone: "after",
              label: "进化后 · 1/1 零返工",
              text: "全新 v3.4 会话首步加载技能，首跑即 PASS（0 违禁词、3 条事实全核验、审校后编辑次数 0），成稿清晰可读。",
            },
          ]
        : [
            {
              tone: "before",
              label: "Before · 0/2 first pass",
              text: "v3.2 missed the dual-link CTA block and v3.3 omitted the standalone Known Limits section—both exited 1 before manual fixes.",
            },
            {
              tone: "evolved",
              label: "Evolved · Brand skill",
              text: "Crystallized nova-release-announcement (Git 3c8a7978) encoding fact checks, banned clichés, and required structure with zero repo changes.",
            },
            {
              tone: "after",
              label: "After · 1/1 zero rework",
              text: "Fresh v3.4 session loaded the skill first and passed lint-copy.mjs on try 1 (0 clichés, 3 verified facts, 0 post-check edits).",
            },
          ],
      primaryLink: { label: zh ? "查看自进化算法与门禁架构" : "Read self-evolution architecture", href: algoHref },
      secondaryLink: { label: zh ? "浏览更多博客与实践" : "Explore blog & guides", href: blogHref },
    },

    {
      id: "office",
      domain: zh ? "Office 办公" : "Office & Ops",
      mechanism: zh ? "长出 3 人专家团" : "3-Role Expert Squad",
      tabTitle: zh ? "Office 办公" : "Office & Ops",
      tabHint: zh ? "自动长出 3 人周报专家团" : "Grows a 3-role board squad",
      title: zh
        ? "从周报活公式屡次被拍平，进化为自动长出一支 3 人专属董事会专家团"
        : "From flattened spreadsheet formulas to growing a dedicated 3-role Board Pack Squad",
      summary: zh
        ? "在周度经营包工作区 weekly-board-pack 中，W50 与 W51 单会话首稿均出现 0 条活公式与内部草稿泄露。Stage-2 Gateway 一次性提炼 7 文件专属专家团 evolved/board-pack-squad，W52 由建模、文稿、独立审计三位专家并行协同，首审 31 条活公式一次过关。"
        : "In weekly-board-pack, W50 and W51 single-chat drafts both leaked internal rows with 0 live Excel formulas. Stage-2 Gateway distilled a complete 7-file squad (evolved/board-pack-squad); on W52, 3 specialists ran in parallel and passed audit on try 1 with 31 live formulas.",
      workspace: "weekly-board-pack",
      assetKind: zh ? "沉淀专家团" : "Evolved squad",
      assetName: "evolved/board-pack-squad",
      commitShort: "6003f05e",
      duration: "3:12",
      video: {
        src: "/media/demos/rsi-office.mp4",
        poster: "/media/demos/rsi-office-poster.png",
        posterAlt: zh
          ? "OpenCorvus Office 办公自进化实录封面：展示新长出的董事会经营包专家团并行调度 excel-modeler 与 deck-writer，并在右侧抽屉核对 31 条活公式"
          : "OpenCorvus Office self-evolution demo showing the newly evolved Board Pack Squad running excel-modeler and deck-writer in parallel with 31 live formulas",
        zhTrack: "/media/demos/rsi-office-zh.vtt",
        enTrack: "/media/demos/rsi-office-en.vtt",
        ariaLabel: zh
          ? "Office 办公领域 3 分钟真实自进化实录视频（weekly-board-pack 专属专家团）"
          : "3-minute Office self-evolution demo video (weekly-board-pack expert squad)",
        chapters: [
          { time: "0:04", seconds: 3.5, label: zh ? "周报仓与低阈值设置" : "Workspace & window" },
          { time: "0:23", seconds: 22.7, label: zh ? "W50 / W51 零公式返工" : "W50 & W51 rework" },
          { time: "1:03", seconds: 62.8, label: zh ? "Gateway 提炼 3 人专家团" : "Distill 3-role squad" },
          { time: "2:09", seconds: 129.2, label: zh ? "W52 三专家并行交付" : "W52 3-role parallel run" },
          { time: "2:41", seconds: 161.2, label: zh ? "独立审计首轮通过" : "Independent 1st-run PASS" },
        ],
      },
      contrast: zh
        ? [
            {
              tone: "before",
              label: "进化前 · 单会话连踩坑",
              text: "W50 与 W51 首稿活公式数均为 0，混入 INTERNAL_DRAFT 内部测算行且摘要漏标总营收与毛利率，连续两周首审 exit 1。",
            },
            {
              tone: "evolved",
              label: "自进化 · 7 文件专家团",
              text: "Gateway 提炼完整专家团 evolved/board-pack-squad（Git 6003f05e）：建模、文稿、独立审计 3 角色 + 共享活公式技能 + DAG 协作流。",
            },
            {
              tone: "after",
              label: "进化后 · 三人协作首过",
              text: "W52 两位作者并发执行、独立审计员单独核算并运行校验，首稿含 31 条 Excel 活公式、0 草稿泄露、首次审计即 PASS（无需返工）。",
            },
          ]
        : [
            {
              tone: "before",
              label: "Before · 0 live formulas",
              text: "W50 and W51 single-chat drafts both had 0 Excel formulas, leaked INTERNAL_DRAFT rows, and missed labelled totals—exiting 1 twice.",
            },
            {
              tone: "evolved",
              label: "Evolved · 7-file squad",
              text: "Distilled evolved/board-pack-squad (Git 6003f05e) with excel-modeler, deck-writer, cfo-auditor, a shared live-formula skill, and a DAG workflow.",
            },
            {
              tone: "after",
              label: "After · 3-role 1st-try PASS",
              text: "On W52, two authors ran in parallel and the independent auditor verified 31 live Excel formulas, 0 draft leaks, and exact KPIs on try 1.",
            },
          ],
      primaryLink: { label: zh ? "浏览即用专家团市场" : "Browse Expert Squads", href: marketHref },
      secondaryLink: { label: zh ? "查看自进化算法架构" : "Self-evolution architecture", href: algoHref },
    },

    {
      id: "research",
      domain: zh ? "深度研究" : "Research",
      mechanism: zh ? "行号溯源 + 三重审计" : "Line Anchors + Audit",
      tabTitle: zh ? "深度研究" : "Research",
      tabHint: zh ? "46/46 原文行号零幻觉首过" : "46/46 source-line anchors",
      title: zh
        ? "告别研报漏标出处与编数字：沉淀行号溯源技能，新专题 46/46 全匹配"
        : "Zero hallucinated numbers: line-anchored citation skill hits 46/46 on a new dataset",
      summary: zh
        ? "在研究简报仓 eval-research-brief 中，KV-Cache 与量化评测两轮初稿均因漏标 [src:...#L行号] 锚点与台账计数被拦截。沉淀 research-citations 技能并提供改动、对话、历史三重审计视图后，全新消融实验简报首次核验即 46/46 锚点零误差通过。"
        : "In eval-research-brief, KV-cache and quantization drafts failed citation checks for missing [src:...#Lline] anchors and ledger counts. After evolving research-citations with diff, chat, and history audit views, an unseen ablation brief passed 46/46 anchors on try 1.",
      workspace: "eval-research-brief",
      assetKind: zh ? "沉淀技能" : "Evolved skill",
      assetName: "research-citations",
      commitShort: "0f9bbe43",
      duration: "3:11",
      video: {
        src: "/media/demos/rsi-research.mp4",
        poster: "/media/demos/rsi-research-poster.png",
        posterAlt: zh
          ? "OpenCorvus 深度研究自进化实录封面：展示消融实验简报中的分歧与实验边界表格，每行均带精确原文行号锚点"
          : "OpenCorvus research self-evolution demo showing the ablation brief divergence table with exact [src:...#Lline] source anchors",
        zhTrack: "/media/demos/rsi-research-zh.vtt",
        enTrack: "/media/demos/rsi-research-en.vtt",
        ariaLabel: zh
          ? "深度研究领域 3 分钟真实自进化实录视频（eval-research-brief）"
          : "3-minute research self-evolution demo video (eval-research-brief)",
        chapters: [
          { time: "0:04", seconds: 3.5, label: zh ? "实验日志与低阈值" : "Logs & thresholds" },
          { time: "0:26", seconds: 26.0, label: zh ? "两次溯源拦截返工" : "Two citation failures" },
          { time: "1:21", seconds: 80.9, label: zh ? "气泡提醒 → 沉淀技能" : "Bubble → citation skill" },
          { time: "1:56", seconds: 116.2, label: zh ? "改动 / 对话 / 历史审计" : "Diff, chat & history" },
          { time: "2:14", seconds: 133.6, label: zh ? "新专题 46/46 一次通过" : "New brief 46/46 1st pass" },
        ],
      },
      contrast: zh
        ? [
            {
              tone: "before",
              label: "进化前 · 0/2 首验通过",
              text: "KV-Cache（1→1→0）与量化复测（1→0）初稿均漏标紧邻行号锚点、缺「分歧与实验边界」表或台账计数偏差，需反复回查修补。",
            },
            {
              tone: "evolved",
              label: "自进化 · 全链路可审计",
              text: "右下角主动气泡触发沉淀 research-citations（Git 0f9bbe43）；停靠栏支持逐行查看 Diff、回溯完整网关对话与版本演进历史。",
            },
            {
              tone: "after",
              label: "进化后 · 46/46 零幻觉",
              text: "全新未见消融实验数据首步加载该技能，首次执行 verify-citations.mjs 即 46/46 行号全匹配、0 幻觉数字、验收后 0 返工。",
            },
          ]
        : [
            {
              tone: "before",
              label: "Before · 0/2 first pass",
              text: "Both the KV-cache brief (1→1→0) and quantization rerun (1→0) missed inline line anchors, boundary tables, or exact ledger totals.",
            },
            {
              tone: "evolved",
              label: "Evolved · Full audit trail",
              text: "Proactive bubble crystallized research-citations (Git 0f9bbe43) with inspectable Unified Diff, Gateway transcript, and version lineage.",
            },
            {
              tone: "after",
              label: "After · 46/46 zero hallucination",
              text: "On unseen ablation logs, the first tool call loaded the skill and passed verify-citations.mjs on try 1 with 46/46 verified line anchors.",
            },
          ],
      primaryLink: { label: zh ? "查看自进化算法架构" : "Read self-evolution architecture", href: algoHref },
      secondaryLink: { label: zh ? "体验交互式系统论文" : "Read interactive systems paper", href: zh ? "/zh-cn/blog/research/" : "/blog/research/" },
    },

    {
      id: "kline",
      domain: zh ? "K 线投资" : "K-Line Investing",
      mechanism: zh ? "零未来函数 + 对话直出 K 线" : "Inline K-Line Skill",
      tabTitle: zh ? "K 线投资" : "K-Line Investing",
      tabHint: zh ? "无未来函数 + 对话直出交互图" : "Inline TradingView K-line",
      title: zh
        ? "两只标的被回测审计拦下且对话看不到图；沉淀技能后，新标的零未来函数首过并当场画出交互 K 线"
        : "Two backtests failed audit with text-only replies; evolved skill passes try 1 and renders an inline K-line chart",
      summary: zh
        ? "在模拟投研仓 kline-alpha-desk 中，600519 与 300750 初稿先后踩中 20 bps 费率、逐笔 T+1 字段与载荷缺失，且回复全是纯文字看不到 K 线图。沉淀 kline-audit 技能后，全新标的 002594 首审即通过，并在同一轮调用原生 candlestick@1 直接在主对话中央渲染全宽 120 日交互 K 线图。"
        : "In kline-alpha-desk, 600519 and 300750 drafts failed audit on fees, T+1 fill fields, and missing chart payloads—with no inline chart in chat. After evolving kline-audit, unseen 002594 passed try 1 and rendered a full-width 120-bar interactive candlestick chart directly in chat.",
      workspace: "kline-alpha-desk",
      assetKind: zh ? "沉淀技能" : "Evolved skill",
      assetName: "kline-audit",
      commitShort: "99b5d7e3",
      duration: "3:09",
      video: {
        src: "/media/demos/rsi-kline.mp4",
        poster: "/media/demos/rsi-kline-poster.png",
        posterAlt: zh
          ? "OpenCorvus K 线投资自进化实录封面：主对话流正中央直接内联渲染 002594 120 交易日交互式红绿蜡烛图、成交量副图与实时十字光标开高低收读数"
          : "OpenCorvus K-line investing self-evolution demo showing a full-width interactive 120-day candlestick and volume chart rendered directly inside the chat stream",
        zhTrack: "/media/demos/rsi-kline-zh.vtt",
        enTrack: "/media/demos/rsi-kline-en.vtt",
        ariaLabel: zh
          ? "K 线投资领域 3 分钟真实自进化实录视频（kline-alpha-desk 与对话直出原生 K 线图）"
          : "3-minute K-line investing self-evolution demo video with native inline candlestick chart",
        chapters: [
          { time: "0:04", seconds: 3.5, label: zh ? "投研仓与低阈值设置" : "Data & thresholds" },
          { time: "0:24", seconds: 24.5, label: zh ? "两标的打回且无 K 线" : "Two fails & no chart" },
          { time: "1:14", seconds: 74.0, label: zh ? "Gateway 沉淀投研技能" : "Gateway skill & diff" },
          { time: "2:01", seconds: 121.2, label: zh ? "002594 零未来函数首过" : "002594 1st-run PASS" },
          { time: "2:33", seconds: 153.0, label: zh ? "对话直出交互式 K 线" : "Inline interactive K-line" },
        ],
      },
      contrast: zh
        ? [
            {
              tone: "before",
              label: "进化前 · 打回且无直出图",
              text: "600519 与 300750 首次审计均 exit 1（漏算买 5 / 卖 15 bps 成本、缺逐笔 T+1 字段或载荷），且对话里只有文字、看不到 K 线图。",
            },
            {
              tone: "evolved",
              label: "自进化 · 投研纪律 + 直出图",
              text: "沉淀 kline-audit（Git 99b5d7e3），固化脚本精算 MA/Wilder RSI、严格 T+1 开盘扣费回测，并要求审计通过后同轮直出 candlestick@1。",
            },
            {
              tone: "after",
              label: "进化后 · 首过 + 满屏 K 线",
              text: "全新标的 002594 首步加载技能、首次审计即 PASS（0 未来函数、净收益 17.51%），主对话直接显示 120 日可交互 K 线与成交量副图。",
            },
          ]
        : [
            {
              tone: "before",
              label: "Before · Fails & no chart",
              text: "Both 600519 and 300750 failed first audit (exit 1 on 20 bps fees, T+1 trade fields, or payload) and returned text-only replies with no chart.",
            },
            {
              tone: "evolved",
              label: "Evolved · Audit + inline chart",
              text: "Crystallized kline-audit (Git 99b5d7e3) enforcing exact MA/RSI math, strict T+1 open fills, 20 bps costs, and inline candlestick@1 output.",
            },
            {
              tone: "after",
              label: "After · 1st-try PASS + K-line",
              text: "Unseen 002594 loaded the skill first, passed audit on try 1 (0 look-ahead, 17.51% net), and rendered a 120-bar interactive K-line right in chat.",
            },
          ],
      primaryLink: { label: zh ? "查看自进化算法架构" : "Read self-evolution architecture", href: algoHref },
      secondaryLink: { label: zh ? "查看历史量化案例博客" : "Read quant case study", href: zh ? "/zh-cn/blog/meridian-quant/" : "/blog/meridian-quant/" },
    },
  ]
}
