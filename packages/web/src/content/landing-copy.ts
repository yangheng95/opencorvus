import { publicNumbers } from "../lib/numbers"
import type { PublicLocale } from "./public-market"

type LandingCta = { readonly label: string; readonly href: string; readonly variant: "primary" | "secondary" }

type LandingVideoChapter = {
  readonly time: string
  readonly seconds: number
  readonly label: string
}

export type LandingCopy = {
  readonly meta: { readonly title: string; readonly description: string }
  readonly hero: {
    readonly eyebrow: string
    readonly title: string
    readonly description: string
    readonly ctas: readonly LandingCta[]
    /** The hero's download control. Labels only — the assets come from the release manifest. */
    readonly download: {
      readonly label: string
      /** Prefixed to the detected platform so the button still reads as an action. */
      readonly verb: string
      readonly detecting: string
      readonly menuLabel: string
      readonly allPlatforms: string
      readonly releaseNote: string
    }
    readonly video: {
      readonly youtubeId: string
      readonly youtubeUrl: string
      readonly poster: string
      readonly posterAlt: string
      readonly duration: string
      readonly playLabel: string
      readonly playAriaLabel: string
      readonly iframeTitle: string
      readonly watchOnYoutube: string
      readonly chaptersAriaLabel: string
      readonly chapters: readonly LandingVideoChapter[]
    }
  }
  readonly closing: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly primaryCta: { readonly label: string; readonly href: string }
    readonly secondaryCtas: readonly LandingCta[]
    readonly morePrompt: string
    readonly moreLinks: readonly { readonly label: string; readonly href: string; readonly external?: boolean }[]
  }
  readonly benchmark: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly strictMetric: string
    readonly baselineLabel: string
    readonly baselineDetail: string
    readonly currentLabel: string
    readonly currentDetail: string
    readonly trackLabel: string
    readonly casesLabel: string
    readonly casesDetail: string
    readonly deltaLabel: string
    readonly deltaDetail: string
    readonly multiplierLabel: string
    readonly multiplierDetail: string
    readonly referenceEyebrow: string
    readonly referenceTitle: string
    readonly notRanking: string
    readonly note: string
  }
  readonly compose: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly caseLabel: string
    readonly paperCaseLabel: string
    readonly missionPromptLabel: string
    readonly requirementsLabel: string
    readonly inputLabel: string
    readonly outputsLabel: string
    readonly overviewLabel: string
    readonly workflowLabel: string
    readonly stagesUnit: string
    readonly milestoneLabel: string
    readonly stageHeading: string
    readonly squadHeading: string
    readonly handoffHeading: string
    readonly squadsUnit: string
    readonly rolesUnit: string
    readonly rolesHeading: string
    readonly scale: {
      readonly summary: string
      readonly openSummary: string
      readonly hint: string
      readonly eyebrow: string
      readonly title: string
      readonly lead: string
      readonly stagesUnit: string
    }
    readonly moreLabel: string
    readonly cta: string
  }
}

const GITHUB = "https://github.com/yangheng95/opencorvus"
const YOUTUBE_ID_ZH = "O0Al8Qz6kKs"
const YOUTUBE_URL_ZH = `https://youtu.be/${YOUTUBE_ID_ZH}`
const VIDEO_POSTER_ZH = "/media/showcase/home-rsi-video-poster.png"
const YOUTUBE_ID_EN = "i-rB-R5MM2w"
const YOUTUBE_URL_EN = `https://youtu.be/${YOUTUBE_ID_EN}`
const VIDEO_POSTER_EN = "/media/showcase/home-rsi-video-poster-en.png"

// Mission cards style the formatted numeral separately from its unit.
export function missionNumbers(locale: PublicLocale) {
  const { count, englishCount } = publicNumbers(locale)
  return {
    count,
    unit(value: number, singular: string, localizedPlural: string) {
      if (locale === "zh-cn") return localizedPlural
      return englishCount(value, singular, localizedPlural).slice(count(value).length + 1)
    },
  }
}

export const landingCopy: Record<PublicLocale, LandingCopy> = {
  "zh-cn": {
    meta: {
      title: "OpenCorvus · 会自己进化的 AI 工作台，越用越懂你",
      description:
        "从日常协作里自动记住你的习惯与规则，一键沉淀复用技能，复杂工作还能一键长出专属专家团并行交付真实成品。",
    },
    hero: {
      eyebrow: "OpenCorvus · 会自己进化的 AI 工作台",
      title: "用久了，越用越懂你。",
      description:
        "不再一遍遍从头教 AI。日常习惯一键沉淀为技能，复杂工作自动长出专属专家团，直接交付能打开、能交互的真实成品。",
      ctas: [
        { label: "看 5 大领域进化实录 ↓", href: "#gallery", variant: "secondary" },
        { label: "浏览专家团", href: "/market/", variant: "secondary" },
      ],
      download: {
        label: "下载桌面端",
        verb: "下载",
        detecting: "识别平台中…",
        menuLabel: "选择平台",
        allPlatforms: "全部平台与格式",
        releaseNote: "从 GitHub Release 下载",
      },
      video: {
        youtubeId: YOUTUBE_ID_ZH,
        youtubeUrl: YOUTUBE_URL_ZH,
        poster: VIDEO_POSTER_ZH,
        posterAlt:
          "OpenCorvus 自进化产品宣传片封面：展示专属发布专家团并行调度三位专家并在右侧成员会话查看独立报告的真实界面",
        duration: "1:28",
        playLabel: "播放产品宣传片",
        playAriaLabel: "播放 OpenCorvus 自进化产品宣传片（1 分 28 秒）",
        iframeTitle: "OpenCorvus 自进化：用久了，越用越懂你｜从记住一件事，到长出一支专家团",
        watchOnYoutube: "在 YouTube 观看",
        chaptersAriaLabel: "视频章节快速跳转",
        chapters: [
          { time: "0:00", seconds: 0, label: "为什么总要从头教" },
          { time: "0:18", seconds: 18, label: "四大进化机制" },
          { time: "0:30", seconds: 30, label: "一键记住经验" },
          { time: "0:57", seconds: 57, label: "专家团并行干活" },
        ],
      },
    },
    closing: {
      eyebrow: "现在就试试",
      title: "从记住一件事，到长出一支团队。",
      lead: "免费开源，装在自己电脑上就能用。自由选用本地或云端模型，工作越用越顺手。",
      primaryCta: { label: "下载桌面端", href: "#download" },
      secondaryCtas: [
        { label: "浏览即用专家团", href: "/market/", variant: "secondary" },
        { label: "3 分钟快速开始", href: "/start/quickstart/", variant: "secondary" },
      ],
      morePrompt: "想了解自进化机制、技术架构与完整实测？",
      moreLinks: [
        { label: "文档", href: "/start/quickstart/" },
        { label: "博客与案例复盘", href: "/blog/" },
        { label: "交互式系统论文", href: "/blog/research/" },
        { label: "GitHub 源码", href: GITHUB, external: true },
      ],
    },
    benchmark: {
      eyebrow: "实测结果",
      title: "Mission 把 Luna 的正确率提升到 {current}",
      lead: "{cases} 个 AutomationBench case，按严格通过标准计分；先看原始模型，再看 OpenCorvus 完整执行后的结果。",
      strictMetric: "严格正确率",
      baselineLabel: "原始 GPT-5.6 Luna",
      baselineDetail: "没有 OpenCorvus Mission 编排",
      currentLabel: "OpenCorvus Mission Base",
      currentDetail: "同一 Luna 模型 · {cases} case",
      trackLabel: "严格正确率从 {baseline} 提升到 {current}",
      casesLabel: "已评测 case",
      casesDetail: "本次冻结样本",
      deltaLabel: "绝对提升",
      deltaDetail: "个百分点",
      multiplierLabel: "相对原始 Luna",
      multiplierDetail: "严格通过率倍数",
      referenceEyebrow: "不同样本参考",
      referenceTitle: "官方 held-out 结果",
      notRanking: "不可横向排名",
      note: "参考值来自所附官方 held-out 对照；它们与本次 {cases}-case 冻结样本不是同一集合，因此只提供量级背景，不构成模型排名。",
    },
    compose: {
      eyebrow: "组合",
      title: "专家团组合起来",
      lead: "最长的工作不是一支队伍干更久，而是几支各自负责一段。",
      caseLabel: "案例",
      paperCaseLabel: "另一个长 Mission",
      missionPromptLabel: "可直接交给 OpenCorvus 的 Mission",
      requirementsLabel: "原始 Mission 要求",
      inputLabel: "输入",
      outputsLabel: "最终必须交付",
      overviewLabel: "六项高层交付",
      workflowLabel: "完整执行工作流",
      stagesUnit: "个阶段",
      milestoneLabel: "本工作流交付",
      stageHeading: "阶段",
      squadHeading: "专家团",
      handoffHeading: "交出什么",
      squadsUnit: "支专家团",
      rolesUnit: "个具名角色",
      rolesHeading: "角色",
      scale: {
        summary: "展开工作流详情",
        openSummary: "收起工作流详情",
        hint: "把 6 项高层交付展开为 5 条工作流、18 个专家团阶段和逐层里程碑。",
        eyebrow: "任务规模 ×3",
        title: "完整任务的阶段与交付安排",
        lead: "从模型与数据证据开始，穿过 CUDA 训练、实时产品、研究发表，最后收敛到独立复现和 GitHub 发布。",
        stagesUnit: "个专家团阶段",
      },
      moreLabel: "其它组合",
      cta: "看组合是怎么跑的",
    },
  },

  root: {
    meta: {
      title: "OpenCorvus · An AI workbench that evolves with you",
      description:
        "Stop repeating yourself every Monday. Turn recurring habits into reusable skills with one click, and grow dedicated expert squads to ship finished, interactive work.",
    },
    hero: {
      eyebrow: "OpenCorvus · Self-Evolving AI Workbench",
      title: "An AI workbench that evolves with you.",
      description:
        "Stop teaching the same rules from scratch. Turn everyday habits into reusable skills with one click, and spin up dedicated expert squads to ship finished work.",
      ctas: [
        { label: "Watch 5 evolution demos ↓", href: "#gallery", variant: "secondary" },
        { label: "Browse Expert Squads", href: "/market/", variant: "secondary" },
      ],
      download: {
        label: "Download",
        verb: "Download",
        detecting: "Detecting platform…",
        menuLabel: "Choose a platform",
        allPlatforms: "All platforms and formats",
        releaseNote: "Served from the GitHub Release",
      },
      video: {
        youtubeId: YOUTUBE_ID_EN,
        youtubeUrl: YOUTUBE_URL_EN,
        poster: VIDEO_POSTER_EN,
        posterAlt:
          "OpenCorvus self-evolution product film cover showing the Board Packet Squad running three Office specialists in parallel alongside the deck-designer report drawer",
        duration: "1:32",
        playLabel: "Watch the film",
        playAriaLabel: "Play the OpenCorvus self-evolution product film (1 minute 32 seconds)",
        iframeTitle: "OpenCorvus Self-Evolution: The Friday Board Pack | From 1-Click Office Skill to Expert Squad",
        watchOnYoutube: "Watch on YouTube",
        chaptersAriaLabel: "Jump to video chapters",
        chapters: [
          { time: "0:00", seconds: 0, label: "The Friday Board Pack" },
          { time: "0:20", seconds: 20, label: "4 evolution pillars" },
          { time: "0:30", seconds: 30, label: "1-click Office skill" },
          { time: "1:05", seconds: 65, label: "3 specialists live" },
        ],
      },
    },
    closing: {
      eyebrow: "Try it today",
      title: "From remembering one habit to growing a whole team.",
      lead: "Free and open source on your own computer. Connect any local or cloud model and watch it get sharper as you work.",
      primaryCta: { label: "Download Desktop", href: "#download" },
      secondaryCtas: [
        { label: "Browse Expert Squads", href: "/market/", variant: "secondary" },
        { label: "3-Minute Quickstart", href: "/start/quickstart/", variant: "secondary" },
      ],
      morePrompt: "Want the technical deep dive, algorithms, and benchmarks?",
      moreLinks: [
        { label: "Docs", href: "/start/quickstart/" },
        { label: "Blog & Case Stories", href: "/blog/" },
        { label: "Interactive Systems Paper", href: "/blog/research/" },
        { label: "GitHub", href: GITHUB, external: true },
      ],
    },
    benchmark: {
      eyebrow: "Measured result",
      title: "Mission raises the same Luna to {current}",
      lead: "{cases} AutomationBench cases scored by strict pass criteria: the unassisted model first, then the result after full OpenCorvus execution.",
      strictMetric: "Strict pass rate",
      baselineLabel: "Original GPT-5.6 Luna",
      baselineDetail: "Without OpenCorvus Mission orchestration",
      currentLabel: "OpenCorvus Mission Base",
      currentDetail: "Same Luna model · {cases} cases",
      trackLabel: "Strict pass rate rises from {baseline} to {current}",
      casesLabel: "Evaluated cases",
      casesDetail: "Current frozen sample",
      deltaLabel: "Absolute lift",
      deltaDetail: "percentage points",
      multiplierLabel: "Versus original Luna",
      multiplierDetail: "strict-pass multiple",
      referenceEyebrow: "Different-sample context",
      referenceTitle: "Official held-out results",
      notRanking: "Not a cross-sample rank",
      note: "Reference values come from the supplied official held-out comparison. They do not use the same sample as this {cases}-case frozen run, so they provide scale context only, not a model ranking.",
    },
    compose: {
      eyebrow: "Composition",
      title: "Squads, combined",
      lead: "The longest work is not one team working longer. It is several, each owning a stage.",
      caseLabel: "Case",
      paperCaseLabel: "Another long Mission",
      missionPromptLabel: "Mission to give OpenCorvus",
      requirementsLabel: "Original Mission requirements",
      inputLabel: "INPUT",
      outputsLabel: "Required final deliveries",
      overviewLabel: "Six high-level deliveries",
      workflowLabel: "Complete execution workflow",
      stagesUnit: "stages",
      milestoneLabel: "Workstream delivery",
      stageHeading: "Stage",
      squadHeading: "Squad",
      handoffHeading: "Hands on",
      squadsUnit: "squads",
      rolesUnit: "named roles",
      rolesHeading: "Roles",
      scale: {
        summary: "Explore the workflow details",
        openSummary: "Collapse the workflow details",
        hint: "Turn six high-level deliveries into five workstreams, eighteen squad-owned stages, and visible milestones.",
        eyebrow: "Workload ×3",
        title: "This is the complete Mission OpenCorvus has to coordinate",
        lead: "It starts with model and data evidence, crosses CUDA training, a live product, and research publication, then converges on independent reproduction and GitHub release.",
        stagesUnit: "squad-owned stages",
      },
      moreLabel: "Other combinations",
      cta: "How composition works",
    },
  },
}
