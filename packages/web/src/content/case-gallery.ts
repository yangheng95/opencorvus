import type { PublicLocale } from "./public-market"

type GalleryCaseID = "meridian-quant" | "obsidian-bastion" | "self-paper"

type GalleryCaseMediaView = {
  readonly id: string
  readonly label: string
  readonly image: Record<PublicLocale,string>
  readonly alt: string
  readonly caption: string
  readonly href?: string
  readonly hrefLabel?: string
}

type GalleryCaseAction = {
  readonly label: string
  readonly href: string
  readonly primary?: boolean
  readonly external?: boolean
}

type GalleryCaseHighlight = {
  readonly label: string
  readonly text: string
}

type GalleryCaseEntry = {
  readonly id: GalleryCaseID
  readonly category: string
  readonly tabTitle: string
  readonly tabHint: string
  readonly title: string
  readonly summary: string
  readonly highlights: readonly GalleryCaseHighlight[]
  readonly actions: readonly GalleryCaseAction[]
  readonly storyHref: string
  readonly storyLabel: string
  readonly archiveHref: string
  readonly archiveLabel: string
  readonly showcase: readonly GalleryCaseMediaView[]
}

/**
 * Product-first showcase cases for the homepage.
 * Focus on what the user can immediately open, play, or download; deep engineering
 * telemetry and audit logs live in the linked blog stories and case archives.
 */
export function galleryCases(locale: PublicLocale): readonly GalleryCaseEntry[] {
  const zh = locale === "zh-cn"
  return [
    {
      id: "meridian-quant",
      category: zh ? "数据分析 + 办公交付" : "Data + Office Pack",
      tabTitle: zh ? "量化研究终端 + 活公式 Excel + PPT" : "Quant Terminal + Live Excel + PPTX",
      tabHint: zh ? "可直接在线调参或下载表格与汇报" : "Interactive backtester & downloadable Office files",
      title: zh
        ? "给一份投研委托，直接交出在线终端、活公式表格和 15 页投委会 PPT"
        : "One research brief, delivered as a live terminal, recalculating Excel, and 15-slide IC deck",
      summary: zh
        ? "不只是画几页好看的图表。OpenCorvus 抓取 10 年真实公开行情，同步做出实时调参网页终端、62.8 万条活公式 Excel 和可编辑投委会 PPT——中途自己查出回测隐患后主动返工，并基于真实结果诚实给出「不建议配置」结论。"
        : "Not just pretty slides. OpenCorvus pulled 10 years of real market data to build a live interactive terminal, a 628K-formula Excel workbook, and an editable 15-slide committee deck—catching a backtest flaw mid-run, fixing it, and honestly concluding 'Do Not Allocate'.",
      highlights: zh
        ? [
            {
              label: "在线交互终端",
              text: "打开网页即可拖动权重、波动率目标与手续费，毫秒级实时重算 10 年收益与回撤曲线。",
            },
            {
              label: "不是死数字表格",
              text: "交付的 Excel 含 62.8 万条可重算公式，PPT 里所有图表与数据全部原生可编辑。",
            },
            {
              label: "会自己挑刺说真话",
              text: "独立复核组中途拦下数据泄漏隐患并返工，最终如实报告策略跑输基准，绝不报喜不报忧。",
            },
          ]
        : [
            {
              label: "Live browser terminal",
              text: "Drag factor weights, volatility targets, or trading costs and watch 10-year returns recompute instantly.",
            },
            {
              label: "Real editable Office files",
              text: "Ships a 628,442-formula Excel workbook and a 15-slide PowerPoint deck with native charts—zero pasted screenshots.",
            },
            {
              label: "Honest self-checking",
              text: "Independent reviewers caught a split-leakage flaw mid-run, fixed it, and delivered a candid 'Do Not Allocate' verdict.",
            },
          ],
      actions: [
        {
          label: zh ? "打开在线量化终端" : "Launch Quant Terminal",
          href: "/demos/meridian-quant/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "下载 15 页 PPTX" : "Download 15-Slide PPTX",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          external: true,
        },
        {
          label: zh ? "下载活公式 Excel" : "Download Live-Formula Excel",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx",
          external: true,
        },
      ],
      storyHref: zh ? "/zh-cn/blog/meridian-quant/" : "/blog/meridian-quant/",
      storyLabel: zh ? "阅读完整案例故事" : "Read the full story",
      archiveHref: zh ? "/zh-cn/cases/meridian-quant/" : "/cases/meridian-quant/",
      archiveLabel: zh ? "查看技术细节档案" : "Technical archive",
      showcase: [
        {
          id: "overview",
          label: zh ? "在线回测终端" : "Live Terminal",
          image: {root:"/media/showcase/case-meridian-overview-dark-en.png","zh-cn":"/media/showcase/case-meridian-overview-light-zh.png"},
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "打开终端亲自调参" : "Try live terminal",
          alt: zh
            ? "Meridian Systematic 量化研究终端中文界面：左侧实时调整权重、波动率目标与交易成本，右侧实时绘制样本外净值与回撤曲线"
            : "Meridian Systematic interactive quant terminal showing live factor sliders, equity curve, and underwater drawdown chart",
          caption: zh
            ? "零依赖浏览器在线回测终端：支持中英与深浅色切换，调参实时重绘十年收益曲线与危机回撤。"
            : "Interactive browser backtesting terminal with EN/ZH and dark/light themes—adjust parameters and watch 10-year performance update live.",
        },
        {
          id: "ic-cover",
          label: zh ? "投委会 15 页 PPT" : "15-Slide IC Deck",
          image: {root:"/media/showcase/case-meridian-ic-cover.png","zh-cn":"/media/showcase/case-meridian-ic-cover.png"},
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          hrefLabel: zh ? "下载完整 PPTX" : "Download PPTX",
          alt: zh
            ? "Meridian 投委会演示文稿封面，基于实证数据直接给出 DECISION / DO NOT ALLOCATE 结论"
            : "Meridian Investment Committee deck cover leading with an honest DECISION / DO NOT ALLOCATE conclusion",
          caption: zh
            ? "15 页原生可编辑投委会汇报稿：基于核验后的数据在首页直截了当给出「不建议配置」结论。"
            : "15-slide editable Investment Committee deck leading on Slide 1 with an honest, evidence-backed recommendation.",
        },
        {
          id: "anatomy",
          label: zh ? "持仓与收益分解" : "Portfolio Breakdown",
          // These two views have only authentic Chinese captures.
          image: {root:"/media/showcase/case-meridian-anatomy-zh.png","zh-cn":"/media/showcase/case-meridian-anatomy-zh.png"},
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "在终端查看组合剖析" : "Open portfolio view",
          alt: zh
            ? "Meridian 组合剖析界面：四大资产类别持仓面积图与 14 只 ETF 净收益贡献瀑布图"
            : "Meridian Portfolio Anatomy view in Chinese showing stacked asset-class exposure and 14-ETF return contribution waterfall",
          caption: zh
            ? "一键拆解资产仓位变化、14 只标的与交易成本对净收益的逐项贡献。"
            : "Interactive exposure history and return-attribution waterfall across 14 ETFs, cash, fees, and financing.",
        },
        {
          id: "calendar",
          label: zh ? "历史危机压力测试" : "Crisis Stress Matrix",
          image: {root:"/media/showcase/case-meridian-calendar-zh.png","zh-cn":"/media/showcase/case-meridian-calendar-zh.png"},
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "查看压力测试视图" : "Open stress matrix",
          alt: zh
            ? "Meridian 月度收益热力日历与 2018、2020、2022、2023-2026 四大历史危机对比表"
            : "Meridian monthly return heatmap and historical crisis stress comparison matrix in Chinese",
          caption: zh
            ? "按年按月着色呈现全周期表现，并直观对比四大历史危机区间的抗跌与收益权衡。"
            : "Monthly return heatmap paired with a four-crisis comparison across major market drawdowns.",
        },
      ],
    },
    {
      id: "obsidian-bastion",
      category: zh ? "完整应用开发" : "Playable Web Game",
      tabTitle: zh ? "《黑曜防线》60fps 策略塔防游戏" : "Obsidian Bastion · 60fps Strategy Game",
      tabHint: zh ? "点开浏览器就能直接玩，带地图编辑器" : "Play immediately in your browser with Map Editor",
      title: zh
        ? "只给一份策划需求，从零做出 60fps 可玩游戏并自己开浏览器测完瑕疵"
        : "One game brief, built from scratch into a 60fps playable game and visually QA'd in Chrome",
      summary: zh
        ? "从抛物线弹道、炸桥实时改道、多跳电网，到 6 大战役、3 名多阶段 Boss、地图编辑器和中英双语界面——OpenCorvus 一次跑完开发、测试并打开真实浏览器逐图修完画面细节，零手工补丁直接点开畅玩。"
        : "Gravity-arc mortars, live bridge-demolition rerouting, power relays, 6 campaigns, 3 multi-phase bosses, a live map editor, and bilingual UI—built, tested, and visually polished in a real browser with zero manual patches.",
      highlights: zh
        ? [
            {
              label: "浏览器秒开 60fps",
              text: "整套成品仅 104 KB 零外部依赖，自带合成音效与配乐，点开链接立刻开局。",
            },
            {
              label: "完整玩法不缩水",
              text: "包含 6 大手写战区、炸桥实时改道、电网超载爆发，以及带路径校验的自定义地图编辑器。",
            },
            {
              label: "真看画面自己修",
              text: "不是代码编过就交差——交付前打开真实浏览器逐屏检查，自动修掉了界面遮挡和提示瑕疵。",
            },
          ]
        : [
            {
              label: "Instant 60fps in browser",
              text: "Ships as a 104 KB zero-dependency bundle with procedural audio—click and start playing immediately.",
            },
            {
              label: "Full game, not a toy demo",
              text: "6 authored levels, live bridge destruction that reroutes enemies, power relays, and a built-in Map Editor.",
            },
            {
              label: "Visually checked in Chrome",
              text: "Opened a live browser to inspect real frames before delivery, catching and fixing 4 HUD and UX issues automatically.",
            },
          ],
      actions: [
        {
          label: zh ? "立即在线试玩《黑曜防线》" : "Play Obsidian Bastion Live",
          href: "/games/obsidian-bastion/",
          primary: true,
          external: true,
        },
      ],
      storyHref: zh ? "/zh-cn/blog/obsidian-bastion/" : "/blog/obsidian-bastion/",
      storyLabel: zh ? "阅读完整制作故事" : "Read the build story",
      archiveHref: zh ? "/zh-cn/cases/obsidian-bastion/" : "/cases/obsidian-bastion/",
      archiveLabel: zh ? "查看验收与测试档案" : "QA & test archive",
      showcase: [
        {
          id: "combat",
          label: zh ? "实机战斗 · 炸桥改道" : "Live Combat",
          image: {root:"/media/showcase/case-obsidian-bastion-combat.png","zh-cn":"/media/showcase/case-obsidian-bastion-combat.png"},
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "立即在线试玩" : "Play live now",
          alt: zh
            ? "《黑曜防线：弹道堡垒》实机战斗画面：上方桥梁炸毁后敌军实时改道，高地迫击炮发射抛物线炮弹拦截"
            : "Obsidian Bastion live combat with demolished bridge rerouting and arcing mortar fire",
          caption: zh
            ? "炸毁熔岩桥后敌军路线实时重算改道，高地迫击炮按抛物线提前量跨峡谷精准拦截。"
            : "Demolishing a lava bridge dynamically reroutes enemy columns while elevated mortars lob gravity-arc shells across the chasm.",
        },
        {
          id: "title",
          label: zh ? "实时战场标题屏" : "Live Title Screen",
          image: {root:"/media/showcase/case-obsidian-bastion-title-en.png","zh-cn":"/media/showcase/case-obsidian-bastion-title-zh.png"},
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "打开游戏主页" : "Open game title",
          alt: zh
            ? "《黑曜防线》主标题画面，背景为实时自主战斗模拟，支持一键中英切换"
            : "Obsidian Bastion live-canvas title screen with instant bilingual switch and audio toggles",
          caption: zh
            ? "主界面背景就是实时运行的 60fps 战斗模拟，右上角可一键无刷新切换中英文与音效开关。"
            : "The title backdrop runs the real 60fps battle simulation with instant EN/ZH switching and audio controls.",
        },
        {
          id: "citadel",
          label: zh ? "终局 Boss 与电网超载" : "Boss & Grid Surge",
          image: {root:"/media/showcase/case-obsidian-bastion-citadel.png","zh-cn":"/media/showcase/case-obsidian-bastion-citadel.png"},
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "挑战第 6 关" : "Play Level 6",
          alt: zh
            ? "第 6 关黑曜圣殿实机画面：放射状金色电网超载爆发迎战多阶段 Boss 无畏利维坦"
            : "Level 6 Obsidian Citadel radial power grid surging against the Dreadnought Leviathan boss",
          caption: zh
            ? "终局战区《黑曜圣殿》：拉通放射状供电网络并开启电网超载，迎战多阶段终极 Boss。"
            : "Endgame Obsidian Citadel: wire radial power relays and trigger Grid Overdrive against a multi-phase boss.",
        },
        {
          id: "editor",
          label: zh ? "内置地图编辑器" : "Map Editor",
          image: {root:"/media/showcase/case-obsidian-bastion-editor.png","zh-cn":"/media/showcase/case-obsidian-bastion-editor.png"},
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "打开地图编辑器" : "Try Map Editor",
          alt: zh
            ? "《黑曜防线》内置实时地图编辑器：绘制地形并即时校验路径连通性，支持一键试玩与关卡码分享"
            : "Obsidian Bastion built-in Map Editor with live route validation, instant Test Play, and share codes",
          caption: zh
            ? "内置地图编辑器：边画地形边校验通路是否合法，支持一键试玩和短码分享自制关卡。"
            : "Built-in Map Editor with live path reachability checks, one-click Test Play, and compact share codes.",
        },
      ],
    },
    {
      id: "self-paper",
      category: zh ? "深度研究 + 出版交付" : "Traceable Research",
      tabTitle: zh ? "9,061 条出处可点击的交互论文 + PDF" : "9,061-Claim Interactive Paper + PDF",
      tabHint: zh ? "每一句结论和数字都能点开查原文出处" : "Every number clicks straight to its primary source",
      title: zh
        ? "告别 AI 瞎编引用：整篇长文 9,061 条数据逐句可点开查出处"
        : "Zero made-up citations: 9,061 claims wired directly to primary sources",
      summary: zh
        ? "写长报告最怕大模型顺口编数字。OpenCorvus 同步交付一份交互式网页论文和 19 页出版级排版 PDF——正文中任意标注点开就能看到原始文件与行号，还经过 8 位独立审稿角色挑刺修订后才定稿。"
        : "Long AI reports usually fall apart once you check a number. OpenCorvus produced both an interactive web paper and a 19-page publication-grade PDF where every claim opens its exact source line—revised after an 8-role peer review.",
      highlights: zh
        ? [
            {
              label: "每条结论可一键溯源",
              text: "正文里 9,061 条标注支持点开查原始出处，并内置离线检索栏按关键词快速核验。",
            },
            {
              label: "网页 + 出版级 PDF 同步出",
              text: "既能在浏览器交互阅读和点击矢量图，也能直接下载排版精良的 19 页双栏 PDF。",
            },
            {
              label: "8 角色审稿挑刺再定稿",
              text: "由独立审稿专家团逐条核查逻辑、统计与引文，修完全部 13 项审稿意见才最终封版。",
            },
          ]
        : [
            {
              label: "Click any claim to verify",
              text: "Every inline badge opens exact file paths and line anchors, plus instant search across all 9,061 claims.",
            },
            {
              label: "Web edition + 19-page PDF",
              text: "Read interactively in the browser with custom vector charts, or open the synchronized two-column LaTeX PDF.",
            },
            {
              label: "Reviewed before sealing",
              text: "An independent 8-role review squad audited logic, stats, and citations—resolving all 13 findings before final release.",
            },
          ],
      actions: [
        {
          label: zh ? "在线阅读交互式论文" : "Read Interactive Paper",
          href: "/papers/self-authored-paper/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "打开 19 页出版级 PDF" : "Open 19-Page PDF",
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          external: true,
        },
        {
          label: zh ? "检索 9,061 条出处账本" : "Search 9,061-Claim Ledger",
          href: "/papers/self-authored-paper/#ledger",
          external: true,
        },
      ],
      storyHref: zh ? "/zh-cn/blog/self-authored-paper/" : "/blog/self-authored-paper/",
      storyLabel: zh ? "阅读完整写作与审稿故事" : "Read the authoring story",
      archiveHref: zh ? "/zh-cn/cases/self-authored-paper/" : "/cases/self-authored-paper/",
      archiveLabel: zh ? "查看审稿台账档案" : "Review register archive",
      showcase: [
        {
          id: "html",
          label: zh ? "交互式网页论文" : "Interactive Web Paper",
          image: {root:"/media/showcase/case-self-paper-html-hero-v2.png","zh-cn":"/media/showcase/case-self-paper-html-hero-v2.png"},
          href: "/papers/self-authored-paper/",
          hrefLabel: zh ? "在线打开阅读" : "Open web paper",
          alt: zh
            ? "交互式 HTML 论文首页：清晰目录导航与带可点击出处标签的正文卡片"
            : "Interactive web paper hero with sticky chapter rail and clickable inline source badges",
          caption: zh
            ? "打开网页即可沉浸阅读，点击正文任意出处标签就能展开对应的原始文件与核验依据。"
            : "Clean interactive web reader where any inline badge expands its underlying source coordinates.",
        },
        {
          id: "ledger",
          label: zh ? "9,061 条出处检索" : "9,061-Claim Search",
          image: {root:"/media/showcase/case-self-paper-ledger-v2.png","zh-cn":"/media/showcase/case-self-paper-ledger-v2.png"},
          href: "/papers/self-authored-paper/#ledger",
          hrefLabel: zh ? "体验出处检索" : "Search claim ledger",
          alt: zh
            ? "交互论文内置的出处检索台账：支持关键词筛选并展开具体源码路径、行号与边界说明"
            : "Built-in interactive Claim Ledger with instant keyword search and expandable source anchors",
          caption: zh
            ? "内置离线出处检索器：按关键词或证据等级秒查任意一条数字的精确来源。"
            : "Built-in instant search across all 9,061 claims—inspect exact paths, lines, and scope notes offline.",
        },
        {
          id: "pdf",
          label: zh ? "19 页出版级 PDF" : "19-Page LaTeX PDF",
          image: {root:"/media/showcase/case-self-paper-pdf-spread-v2.png","zh-cn":"/media/showcase/case-self-paper-pdf-spread-v2.png"},
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          hrefLabel: zh ? "打开完整 PDF" : "Open full PDF",
          alt: zh
            ? "19 页双栏出版级 PDF 跨页展示，含清晰标题刊头、矢量图表与数据表"
            : "Two-page spread of the 19-page two-column editorial PDF with embedded vector figures",
          caption: zh
            ? "同步排版的 19 页双栏出版级 PDF，与网页版共享同一套核验数据与自绘矢量图表。"
            : "Synchronized 19-page publication-grade PDF sharing the exact same verified figures and tables.",
        },
      ],
    },
  ]
}
